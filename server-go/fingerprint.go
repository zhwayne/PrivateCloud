package cloud

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"unicode/utf16"
)

// 输入为补完默认值的 v1 字段映射。Python 的排序、ASCII 转义与分隔空格均参与摘要。
// 仅处理上传字段与无浮点歧义的清单，日期需先按原模型规范化。
func legacyJSON(fields map[string]any) (string, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(fields); err != nil {
		return "", err
	}
	var out bytes.Buffer
	quoted, escaped := false, false
	for _, r := range buf.String()[:buf.Len()-1] {
		if r >= 127 {
			for _, unit := range utf16.Encode([]rune{r}) {
				fmt.Fprintf(&out, "\\u%04x", unit)
			}
			continue
		}
		out.WriteRune(r)
		if escaped {
			escaped = false
			continue
		}
		switch r {
		case '\\':
			escaped = true
		case '"':
			quoted = !quoted
		case ',', ':':
			if !quoted {
				out.WriteByte(' ')
			}
		}
	}
	return out.String(), nil
}

func fingerprint(fields map[string]any) (string, error) {
	raw, err := legacyJSON(fields)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:]), nil
}
