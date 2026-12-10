/**
 * The Go examples: the page loads them the first time one is picked, and takes their ids and
 * titles from the menu. Each is a program, and `logs` is what it prints. The page does not run
 * Go, so they have no test calls; the tests build and run them before and after with Go.
 */
import { GO_MENU, type GoExampleId } from './go-menu.ts';
import type { Example } from './types.ts';

/** An example without what the menu says of it. */
type Body = Omit<Example, 'id' | 'title'>;

const hello: Body = {
  code: `package main

import "fmt"

func greet(name string) string {
	if name == "" {
		return "Hello, Gopher!"
	}
	return fmt.Sprintf("Hello, %s!", name)
}

func main() {
	fmt.Println(greet(""))
	fmt.Println(greet("世界"))
}
`,
  logs: ['Hello, Gopher!', 'Hello, 世界!'],
  cases: [],
};

const config: Body = {
  code: `package main

import (
	"bufio"
	"errors"
	"fmt"
	"strconv"
	"strings"
)

const sample = \`# server settings
host = localhost
port = 8080
debug = true
\`

type Config struct {
	Host  string
	Port  int
	Debug bool
}

func parse(text string) (Config, error) {
	cfg := Config{Host: "127.0.0.1", Port: 80}
	scanner := bufio.NewScanner(strings.NewReader(text))
	line := 0
	for scanner.Scan() {
		line++
		raw := strings.TrimSpace(scanner.Text())
		if raw == "" || strings.HasPrefix(raw, "#") {
			continue
		}
		key, value, ok := strings.Cut(raw, "=")
		if !ok {
			return Config{}, fmt.Errorf("line %d: no = in %q", line, raw)
		}
		key = strings.TrimSpace(key)
		value = strings.TrimSpace(value)
		switch key {
		case "host":
			cfg.Host = value
		case "port":
			port, err := strconv.Atoi(value)
			if err != nil {
				return Config{}, fmt.Errorf("line %d: %w", line, err)
			}
			cfg.Port = port
		case "debug":
			cfg.Debug = value == "true"
		default:
			return Config{}, errors.New("unknown key: " + key)
		}
	}
	return cfg, scanner.Err()
}

func main() {
	cfg, err := parse(sample)
	if err != nil {
		fmt.Println("error:", err)
		return
	}
	fmt.Printf("%s:%d debug=%v\\n", cfg.Host, cfg.Port, cfg.Debug)
	for _, text := range []string{"port = eighty", "colour = blue", "timeout"} {
		_, err := parse(text)
		fmt.Println("error:", err)
	}
}
`,
  logs: [
    'localhost:8080 debug=true',
    'error: line 1: strconv.Atoi: parsing "eighty": invalid syntax',
    'error: unknown key: colour',
    'error: line 1: no = in "timeout"',
  ],
  cases: [],
};

const rateLimit: Body = {
  code: `package main

import (
	"fmt"
	"time"
)

// Bucket hands out tokens at a steady rate, and holds no more than its capacity.
type Bucket struct {
	capacity float64
	tokens   float64
	perSec   float64
	last     time.Duration
}

func NewBucket(capacity, perSec float64) *Bucket {
	return &Bucket{capacity: capacity, tokens: capacity, perSec: perSec}
}

// Allow adds the tokens earned since the last call, then takes one if there is one.
func (b *Bucket) Allow(now time.Duration) bool {
	earned := (now - b.last).Seconds() * b.perSec
	b.last = now
	b.tokens = min(b.capacity, b.tokens+earned)
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

func main() {
	bucket := NewBucket(3, 2)
	allowed := 0
	for i := range 8 {
		now := time.Duration(i) * 150 * time.Millisecond
		if bucket.Allow(now) {
			allowed++
			fmt.Println(now, "ok")
		} else {
			fmt.Println(now, "wait")
		}
	}
	fmt.Println("allowed:", allowed)
}
`,
  logs: [
    '0s ok',
    '150ms ok',
    '300ms ok',
    '450ms wait',
    '600ms ok',
    '750ms wait',
    '900ms wait',
    '1.05s ok',
    'allowed: 5',
  ],
  cases: [],
};

const wordCount: Body = {
  code: `package main

import (
	"fmt"
	"sort"
	"strings"
	"sync"
)

var lines = []string{
	"the quick brown fox",
	"jumps over the lazy dog",
	"the dog sleeps",
}

func countWords(line string) map[string]int {
	counts := make(map[string]int)
	for _, word := range strings.Fields(line) {
		counts[word]++
	}
	return counts
}

func main() {
	results := make(chan map[string]int)
	var wg sync.WaitGroup
	for _, line := range lines {
		wg.Add(1)
		go func(text string) {
			defer wg.Done()
			results <- countWords(text)
		}(line)
	}
	go func() {
		wg.Wait()
		close(results)
	}()

	total := make(map[string]int)
	for counts := range results {
		for word, n := range counts {
			total[word] += n
		}
	}
	words := make([]string, 0, len(total))
	for word := range total {
		words = append(words, word)
	}
	sort.Slice(words, func(i, j int) bool {
		if total[words[i]] != total[words[j]] {
			return total[words[i]] > total[words[j]]
		}
		return words[i] < words[j]
	})
	for _, word := range words[:3] {
		fmt.Println(word, total[word])
	}
}
`,
  logs: ['the 3', 'dog 2', 'brown 1'],
  cases: [],
};

const BODIES: Readonly<Record<GoExampleId, Body>> = {
  hello,
  config,
  'rate-limit': rateLimit,
  'word-count': wordCount,
};

export const GO_EXAMPLES: readonly Example[] = GO_MENU.map((entry) => ({
  ...entry,
  ...BODIES[entry.id],
}));
