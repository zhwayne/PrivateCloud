package cloud

import "syscall"

func diskUnit(stat syscall.Statfs_t) int64 {
	return int64(stat.Bsize)
}
