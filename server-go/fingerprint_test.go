package cloud

import (
	"encoding/json"
	"os"
	"testing"
)

func TestLegacyJSON(t *testing.T) {
	raw, e := os.ReadFile("../server/tests/v1.json")
	if e != nil {
		t.Fatal(e)
	}
	var v struct{ Upload, SHA256, Manifest string }
	if e = json.Unmarshal(raw, &v); e != nil {
		t.Fatal(e)
	}
	for _, sample := range []string{v.Upload, v.Manifest} {
		var fields map[string]any
		if e = json.Unmarshal([]byte(sample), &fields); e != nil {
			t.Fatal(e)
		}
		got, e := legacyJSON(fields)
		if e != nil || got != sample {
			t.Fatal(got, e)
		}
		if sample == v.Upload {
			hash, e := fingerprint(fields)
			if e != nil || hash != v.SHA256 {
				t.Fatal(hash, e)
			}
		}
	}
}
