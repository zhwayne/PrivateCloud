package cloud

import (
	"crypto/subtle"
	"encoding/base64"
	"strings"

	"golang.org/x/crypto/argon2"
)

// 仅接受冻结基线使用的参数，避免由库内字符串决定内存和线程预算。
func matchesPassword(encoded, password string) bool {
	suffix, ok := strings.CutPrefix(encoded, "$argon2id$v=19$m=65536,t=3,p=4$")
	if !ok {
		return false
	}
	saltText, keyText, ok := strings.Cut(suffix, "$")
	if !ok {
		return false
	}
	salt, e := base64.RawStdEncoding.DecodeString(saltText)
	if e != nil || len(salt) != 16 {
		return false
	}
	key, e := base64.RawStdEncoding.DecodeString(keyText)
	if e != nil || len(key) != 32 {
		return false
	}
	actual := argon2.IDKey([]byte(password), salt, 3, 65536, 4, 32)
	return subtle.ConstantTimeCompare(actual, key) == 1
}
