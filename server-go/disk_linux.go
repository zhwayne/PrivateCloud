package cloud

import "syscall"

// Linux 按 Frsize 统计块数。Colima 共享目录的 Bsize 是建议 I/O 大小。
func diskUnit(stat syscall.Statfs_t) int64 {
	if stat.Frsize > 0 {
		return int64(stat.Frsize)
	}
	return int64(stat.Bsize)
}
