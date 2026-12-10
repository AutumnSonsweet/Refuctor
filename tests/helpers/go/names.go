// Command names says what every identifier of some Go code stands for, as go/types sees it: the
// judge the engine's own scope analysis is compared with.
//
//	names snippets   reads a JSON array of sources, each a file of its own package
//	names dirs [views]
//	                 reads a JSON array of package folders, and checks each package's files
//	                 with its in-package tests, then its external tests: as they are, then
//	                 once with each overlay of views, a JSON file of an array of objects from
//	                 file paths to sources read in their place
//	names files      reads a JSON array of package folders and writes the paths of the files
//	                 dirs checks, one JSON string per line
//
// It writes one JSON line per file: its view (0 for the files as they are, n for the nth
// overlay), its path (the index of a snippet) and its identifiers as [byte offset, kind, byte
// offset of the declaration or -1]. Kinds:
//
//	L  declared in the same file, at the offset given
//	P  an import of the same file, declared at the offset given
//	F  a field or method
//	U  predeclared
//	X  declared in another file or package
//
// Identifiers that stand for nothing (a package clause's name, the `v` of `v := x.(type)`, `_`)
// are left out, and so is the `.` of a dot import. Type errors are counted and otherwise ignored: what was resolved is still listed.
package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/build"
	"go/importer"
	"go/parser"
	"go/token"
	"go/types"
	"os"
	"path/filepath"
)

type output struct {
	View   int     `json:"view"`
	Path   string  `json:"path"`
	Names  [][]any `json:"names"`
	Errors int     `json:"errors"`
}

var (
	fset = token.NewFileSet()
	imp  = importer.ForCompiler(fset, "source", nil)
	out  = bufio.NewWriter(os.Stdout)

	// Sources read in place of the files at their paths.
	overlay = map[string]string{}
	// The view being checked: 0 for the files as they are, n for the nth overlay.
	view = 0
)

func main() {
	defer out.Flush()
	var inputs []string
	if err := json.NewDecoder(os.Stdin).Decode(&inputs); err != nil {
		fail(err)
	}
	switch mode := os.Args[1]; mode {
	case "snippets":
		for i, source := range inputs {
			name := fmt.Sprint(i)
			file, err := parser.ParseFile(fset, name, source, parser.ParseComments|parser.SkipObjectResolution)
			if err != nil {
				fail(err)
			}
			check(file.Name.Name, []*ast.File{file})
		}
	case "dirs":
		views := []map[string]string{{}}
		if len(os.Args) > 2 {
			views = append(views, readViews(os.Args[2])...)
		}
		pkgs := packages(inputs)
		// The packages they import are read once, for every view.
		for view = range views {
			overlay = views[view]
			for _, pkg := range pkgs {
				check(pkg.Name, parse(pkg.Dir, append(pkg.GoFiles, pkg.TestGoFiles...)))
				if len(pkg.XTestGoFiles) > 0 {
					check(pkg.Name+"_test", parse(pkg.Dir, pkg.XTestGoFiles))
				}
			}
		}
	case "files":
		for _, pkg := range packages(inputs) {
			for _, name := range append(append(pkg.GoFiles, pkg.TestGoFiles...), pkg.XTestGoFiles...) {
				line, err := json.Marshal(filepath.Join(pkg.Dir, name))
				if err != nil {
					fail(err)
				}
				out.Write(append(line, '\n'))
			}
		}
	default:
		fail(fmt.Errorf("unknown mode %q", mode))
	}
}

// The packages in the folders, as go build sees them here without cgo. A folder with none is
// left out.
func packages(dirs []string) []*build.Package {
	ctxt := build.Default
	ctxt.CgoEnabled = false
	var pkgs []*build.Package
	for _, dir := range dirs {
		pkg, err := ctxt.ImportDir(dir, 0)
		if err == nil {
			pkgs = append(pkgs, pkg)
		}
	}
	return pkgs
}

func readViews(path string) []map[string]string {
	data, err := os.ReadFile(path)
	if err != nil {
		fail(err)
	}
	var overlays []map[string]string
	if err := json.Unmarshal(data, &overlays); err != nil {
		fail(err)
	}
	views := make([]map[string]string, len(overlays))
	for i, sources := range overlays {
		views[i] = map[string]string{}
		for file, source := range sources {
			views[i][filepath.Clean(file)] = source
		}
	}
	return views
}

func parse(dir string, names []string) []*ast.File {
	var files []*ast.File
	for _, name := range names {
		path := filepath.Join(dir, name)
		var src any
		if source, ok := overlay[path]; ok {
			src = source
		}
		file, err := parser.ParseFile(fset, path, src, parser.ParseComments|parser.SkipObjectResolution)
		if err == nil {
			files = append(files, file)
		}
	}
	return files
}

func check(name string, files []*ast.File) {
	if len(files) == 0 {
		return
	}
	info := &types.Info{
		Defs: make(map[*ast.Ident]types.Object),
		Uses: make(map[*ast.Ident]types.Object),
	}
	errors := 0
	conf := types.Config{Importer: imp, Error: func(error) { errors++ }}
	conf.Check(name, fset, files, info)
	for _, file := range files {
		path := fset.File(file.Pos()).Name()
		result := output{View: view, Path: path, Names: [][]any{}, Errors: errors}
		ast.Inspect(file, func(n ast.Node) bool {
			id, ok := n.(*ast.Ident)
			if !ok || id.Name == "_" || id.Name == "." {
				return true
			}
			// An embedded field defines a field and uses a type: the type is what it names.
			obj := info.Uses[id]
			if obj == nil {
				obj = info.Defs[id]
			}
			if obj == nil {
				return true
			}
			kind, decl := classify(obj, path)
			result.Names = append(result.Names, []any{fset.Position(id.Pos()).Offset, kind, decl})
			return true
		})
		line, err := json.Marshal(result)
		if err != nil {
			fail(err)
		}
		out.Write(append(line, '\n'))
	}
}

func classify(obj types.Object, path string) (string, int) {
	switch o := obj.(type) {
	case *types.Var:
		if o.IsField() {
			return "F", -1
		}
	case *types.Func:
		if sig, ok := o.Type().(*types.Signature); ok && sig.Recv() != nil {
			return "F", -1
		}
	}
	if obj.Parent() == types.Universe || !obj.Pos().IsValid() {
		return "U", -1
	}
	pos := fset.Position(obj.Pos())
	if pos.Filename != path {
		return "X", -1
	}
	if _, ok := obj.(*types.PkgName); ok {
		return "P", pos.Offset
	}
	return "L", pos.Offset
}

func fail(err error) {
	out.Flush()
	fmt.Fprintln(os.Stderr, err)
	os.Exit(1)
}
