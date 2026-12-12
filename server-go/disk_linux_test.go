package cloud

import (
	"syscall"
	"testing"
)

func TestSharedDiskUnit(t *testing.T) {
	if diskUnit(syscall.Statfs_t{Bsize: 1048576, Frsize: 4096}) != 4096 {
		t.Fatal("共享目录容量单位错误")
	}
}
