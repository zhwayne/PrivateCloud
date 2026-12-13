package cloud

import (
	"os"
	"testing"
	"time"
)

// 建一个目录和若干文件，返回根目录 ID 与各节点 ID。
func seedDrive(t *testing.T, c client) (root string, folder, text, image string) {
	t.Helper()
	root = str(c.call("GET", "nodes", nil, 200)["root_id"])
	c.headers.Set("Idempotency-Key", key())
	folder = str(c.call("POST", "nodes", M{"parent_id": root, "name": "zzz 目录"}, 200)["id"])
	// 文件名刻意排在目录之前，验证目录优先而不是按名称排序。
	text = uploadInto(t, c, root, "aaa.txt", "text-payload")
	image = uploadInto(t, c, root, "bbb.JPG", "image-payload")
	return
}

func names(page M) []string {
	list := []string{}
	for _, row := range page["items"].([]any) {
		list = append(list, str(row.(M)["name"]))
	}
	return list
}

func TestListFoldersFirst(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	seedDrive(t, c)
	got := names(c.call("GET", "nodes", nil, 200))
	if len(got) != 3 || got[0] != "zzz 目录" || got[1] != "aaa.txt" || got[2] != "bbb.JPG" {
		t.Fatal(got)
	}
}

// 排序键改成复合文本后，游标分页仍必须不重不漏。
func TestListCursorCoversEveryNode(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	root := str(c.call("GET", "nodes", nil, 200)["root_id"])
	c.headers.Set("Idempotency-Key", key())
	c.call("POST", "nodes", M{"parent_id": root, "name": "目录"}, 200)
	for _, name := range []string{"a.txt", "b.txt", "c.txt", "d.txt"} {
		uploadInto(t, c, root, name, "payload-"+name)
	}
	for _, sort := range []string{"name", "created", "newest", "size"} {
		seen := map[string]bool{}
		path := "nodes?sort=" + sort + "&limit=2"
		for i := 0; i < 10; i++ {
			page := c.call("GET", path, nil, 200)
			for _, name := range names(page) {
				if seen[name] {
					t.Fatalf("%s 排序重复返回 %s", sort, name)
				}
				seen[name] = true
			}
			cursor := page["next_cursor"]
			if cursor == nil {
				break
			}
			path = "nodes?sort=" + sort + "&limit=2&cursor=" + str(cursor)
		}
		if len(seen) != 5 {
			t.Fatalf("%s 排序只返回 %d 项：%v", sort, len(seen), seen)
		}
	}
}

func TestListCategory(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	_, _, _, image := seedDrive(t, c)
	got := names(c.call("GET", "nodes?category=image", nil, 200))
	if len(got) != 1 || got[0] != "bbb.JPG" {
		t.Fatal(got)
	}
	// 分类不包含目录，也不包含其他类型。
	if items := c.call("GET", "nodes?category=video", nil, 200)["items"].([]any); len(items) != 0 {
		t.Fatal(items)
	}
	if items := c.call("GET", "nodes?category=other", nil, 200)["items"].([]any); len(items) != 0 {
		t.Fatal(items)
	}
	if items := c.call("GET", "nodes?category=document", nil, 200)["items"].([]any); len(items) != 1 {
		t.Fatal(items)
	}
	c.call("GET", "nodes?category=bogus", nil, 422)
	_ = image
}

// 分类与搜索可以叠加，且游标绑定当前条件，换条件后旧游标必须失效。
func TestListCategoryCursorIsScoped(t *testing.T) {
	r, _, _ := newRoot(t)
	c := login(t, r)
	root, _, _, _ := seedDrive(t, c)
	uploadInto(t, c, root, "ccc.md", "second-document")
	page := c.call("GET", "nodes?category=document&limit=1", nil, 200)
	cursor := str(page["next_cursor"])
	if cursor == "" {
		t.Fatal("应当还有下一页")
	}
	c.call("GET", "nodes?category=image&limit=1&cursor="+cursor, nil, 409)
}

func TestDriveScale(t *testing.T) {
	if os.Getenv("PC_SELECTION_SCALE") != "1" {
		t.Skip("设置 PC_SELECTION_SCALE=1 测试万项目录")
	}
	r, _, _ := newRoot(t)
	c := login(t, r)
	root, folder, file, _ := seedDrive(t, c)
	for range 8 {
		c.headers.Set("Idempotency-Key", key())
		folder = str(c.call("POST", "nodes", M{"parent_id": folder, "name": "子目录"}, 200)["id"])
	}
	// 目录引用同一合成对象，测元数据分页和目录树，不把逻辑大小当实际写入。
	exec(r.db, `with recursive seq(n) as (values(1) union all select n+1 from seq where n<10000)
 insert into node(id,owner,parent,name,name_key,blob,created) select 'copy'||n,?,?,n||'.txt',n||'.txt',blob,unixepoch() from seq,node where id=?`, root, folder, file)
	start := time.Now()
	seen := map[string]bool{}
	cursor := ""
	for pages := 0; pages < 51; pages++ {
		page := c.call("GET", "nodes?limit=200&parent_id="+folder+"&cursor="+cursor, nil, 200)
		if pages == 0 {
			t.Log("万项目录首屏", time.Since(start))
		}
		for _, name := range names(page) {
			if seen[name] {
				t.Fatal("文件重复")
			}
			seen[name] = true
		}
		cursor = str(page["next_cursor"])
		if cursor == "" {
			break
		}
	}
	if len(seen) != 10000 || cursor != "" {
		t.Fatal(len(seen))
	}
	t.Log("九层目录全部分页", time.Since(start))
}
