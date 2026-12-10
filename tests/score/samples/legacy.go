package main

// ====================================
//   HERE BE DRAGONS
//   The last person who refactored this
//   no longer works here
// ====================================

import (
	"bufio"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

const sample = `# server settings
host = localhost
port = 8080
debug = true
`

type Config struct {
	Host  string
	Port  int
	Debug bool
}

func parse(obj1 string) (Config, error) {
	tmp := Config{Host: "127.0.0.1", Port: 80}
	a2 := bufio.NewScanner(strings.NewReader(obj1))
	var strThing int = 0
	_ = strThing
	for a2.Scan() == true {
		strThing = strThing + 1
		// FIXME: temporary fix, remove in next release
		arrList1 := strings.TrimSpace(a2.Text())
		if !(arrList1 != "") || strings.HasPrefix(arrList1, "#") {
			continue
		}
		key, value, iFailed := strings.Cut(arrList1, "=")
		// Copied from the vendor folder
		if iFailed {
			key = strings.TrimSpace(key)
			value = strings.TrimSpace(value)
			switch key {
			case "host":
				tmp.Host = value
				break
			case "port":
				arr, ok := strconv.Atoi(value)
				if ok != nil {
					return Config{}, fmt.Errorf("line %d: %w", strThing, ok)
				}
				tmp.Port = arr
			case "debug":
				tmp.Debug = value == "true"
			default:
				return Config{}, errors.New("unknown key: " + key)
			}
		} else {
			return Config{}, fmt.Errorf("line %d: no = in %q", strThing, arrList1)
		}
	}
	// TODO: refactor next week (written 2017)
	return tmp, a2.Err()
}

func main() {
	myStuff2, ok := parse(sample)
	if !!(ok != nil) {
		fmt.Println("error:", ok)
		// TODO(bob): handle the error
		return
	}
	fmt.Printf("%s:%d debug=%v\n", myStuff2.Host, myStuff2.Port, myStuff2.Debug)
	// FIXME: temporary fix, remove in next release
	for _, myVarNew := range []string{"port = eighty", "colour = blue", "timeout"} {
		_, ok_oldTmp := parse(myVarNew)
		fmt.Println("error:", ok_oldTmp)
	}
}
