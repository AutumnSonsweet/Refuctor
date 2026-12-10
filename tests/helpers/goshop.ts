import type { ProjectFile } from '../../src/engine/index.ts';

/**
 * A small Go module: a command, a package of three files with a pair that build constraints pick
 * from, its tests inside the package and out of it (examples with their output), a package that
 * embeds a folder, a generator the go command never builds, and files it leaves out by where
 * they are: testdata, a folder whose name starts with `_`.
 */
export const GOSHOP: readonly ProjectFile[] = [
  { path: 'go.mod', code: 'module example.com/goshop\n\ngo 1.22\n' },
  { path: 'README.md', code: '# goshop\n\nAdds up a basket: `go run .`\n' },
  {
    path: 'main.go',
    code: `// Command goshop adds up a basket and prints the receipt.
package main

import (
	"fmt"
	"os"

	"example.com/goshop/cart"
	"example.com/goshop/web"
)

func main() {
	basket := cart.New()
	basket.Add("apple", 3, 120)
	basket.Add("bread", 1, 450)
	basket.Add("milk", 2, 99)
	if err := basket.Add("ghost", 0, 100); err != nil {
		fmt.Println("skipped:", err)
	}
	for _, line := range basket.Lines() {
		fmt.Println(line)
	}
	total := cart.Discount(basket.Total(), 10)
	fmt.Println("total:", cart.Money(total))
	fmt.Println("built for:", cart.Platform())
	fmt.Println("page:", web.Title(), web.Files())
	if total <= 0 {
		os.Exit(1)
	}
}
`,
  },
  {
    path: 'cart/cart.go',
    code: `// Package cart keeps a basket of items and adds up what it costs.
package cart

import (
	"errors"
	"fmt"
	"sort"
)

// ErrEmpty says an item came with no quantity.
var ErrEmpty = errors.New("no quantity")

// Item is one line of the basket.
type Item struct {
	Name     string
	Quantity int
	Price    int
}

// Cart holds items by name.
type Cart struct {
	items map[string]Item
}

// New returns an empty cart.
func New() *Cart {
	return &Cart{items: map[string]Item{}}
}

// Add puts quantity of an item into the cart, at a price in cents.
func (c *Cart) Add(name string, quantity, price int) error {
	if quantity <= 0 {
		return fmt.Errorf("%s: %w", name, ErrEmpty)
	}
	item := c.items[name]
	item.Name = name
	item.Quantity += quantity
	item.Price = price
	c.items[name] = item
	return nil
}

// Total is what the cart costs, in cents.
func (c *Cart) Total() int {
	total := 0
	for _, item := range c.items {
		total += subtotal(item)
	}
	return total
}

// Lines are the cart's items, one line each, by name.
func (c *Cart) Lines() []string {
	names := make([]string, 0, len(c.items))
	for name := range c.items {
		names = append(names, name)
	}
	sort.Strings(names)
	var lines []string
	for _, name := range names {
		item := c.items[name]
		line := fmt.Sprintf("%-6s x%d %s", item.Name, item.Quantity, Money(subtotal(item)))
		lines = append(lines, line)
	}
	return lines
}
`,
  },
  {
    path: 'cart/money.go',
    code: `package cart

import "fmt"

// Money writes cents as an amount.
func Money(cents int) string {
	sign := ""
	if cents < 0 {
		sign = "-"
		cents = -cents
	}
	return fmt.Sprintf("%s%d.%02d", sign, cents/100, cents%100)
}

// Discount takes a percentage off a total, rounding down.
func Discount(total, percent int) int {
	if percent <= 0 {
		return total
	}
	if percent >= 100 {
		return 0
	}
	return total - total*percent/100
}

func subtotal(item Item) int {
	return item.Quantity * item.Price
}
`,
  },
  {
    path: 'cart/platform_windows.go',
    code: `// Copyright the goshop authors.

//go:build windows

package cart

// Platform names the system the cart was built for.
func Platform() string {
	return "windows"
}
`,
  },
  {
    path: 'cart/platform_other.go',
    code: `//go:build !windows
// +build !windows

package cart

// Platform names the system the cart was built for.
func Platform() string {
	return "other"
}
`,
  },
  {
    path: 'cart/cart_test.go',
    code: `package cart

import "testing"

func TestSubtotal(t *testing.T) {
	got := subtotal(Item{Name: "tea", Quantity: 3, Price: 250})
	if got != 750 {
		t.Fatalf("subtotal = %d, want 750", got)
	}
}

func TestAddRejectsNothing(t *testing.T) {
	c := New()
	if err := c.Add("air", 0, 1); err == nil {
		t.Fatal("added an item with no quantity")
	}
	if c.Total() != 0 {
		t.Fatalf("total = %d, want 0", c.Total())
	}
}
`,
  },
  {
    path: 'cart/example_test.go',
    code: `package cart_test

import (
	"fmt"

	"example.com/goshop/cart"
)

func ExampleMoney() {
	fmt.Println(cart.Money(1234))
	fmt.Println(cart.Money(-5))
	// Output:
	// 12.34
	// -0.05
}

func ExampleDiscount() {
	for _, percent := range []int{0, 10, 150} {
		fmt.Println(cart.Discount(1000, percent))
	}
	// Output:
	// 1000
	// 900
	// 0
}
`,
  },
  {
    path: 'web/web.go',
    code: `// Package web holds the shop's page.
package web

import (
	"embed"
	"strings"
)

//go:embed static
var static embed.FS

// Title is the page's title.
func Title() string {
	page, err := static.ReadFile("static/index.html")
	if err != nil {
		return ""
	}
	text := string(page)
	start := strings.Index(text, "<title>")
	end := strings.Index(text, "</title>")
	if start < 0 || end < start {
		return ""
	}
	return text[start+len("<title>") : end]
}

// Files counts the files the page is made of.
func Files() int {
	entries, err := static.ReadDir("static")
	if err != nil {
		return 0
	}
	return len(entries)
}
`,
  },
  {
    path: 'web/static/index.html',
    code: '<!doctype html>\n<title>goshop</title>\n<p>Adds up a basket.</p>\n',
  },
  {
    path: 'tools/gen.go',
    code: `//go:build ignore

// Gen writes nothing yet: a generator someone meant to finish.
package main

import "fmt"

func main() {
	fmt.Println("nothing to generate")
}
`,
  },
  { path: 'testdata/broken.go', code: 'package broken\n\nfunc (\n' },
  {
    path: '_attic/old.go',
    code: 'package attic\n\nfunc old(x int) int {\n\treturn x + 1\n}\n',
  },
];
