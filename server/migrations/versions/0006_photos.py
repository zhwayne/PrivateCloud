from alembic import op

revision = "0006"
down_revision = "0005"


def upgrade():
    # 来源键由登记设备与图库世代组成，云端集合使用单独命名空间。
    op.execute("""CREATE TABLE batch(
      id TEXT PRIMARY KEY NOT NULL,owner TEXT NOT NULL REFERENCES account(id),
      device TEXT NOT NULL,epoch TEXT NOT NULL,client_id TEXT NOT NULL,
      manifest TEXT NOT NULL,sequence INTEGER,completed INTEGER,
      UNIQUE(device,epoch,client_id),UNIQUE(device,epoch,sequence))""")
    op.execute("""CREATE TABLE asset(
      id TEXT PRIMARY KEY NOT NULL,owner TEXT NOT NULL REFERENCES account(id),
      source TEXT NOT NULL,local_id TEXT NOT NULL,kind TEXT NOT NULL,
      version INTEGER NOT NULL,metadata TEXT NOT NULL,taken TEXT,
      removed INTEGER NOT NULL DEFAULT 0,favorite INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 1, UNIQUE(source,local_id))""")
    op.execute("CREATE INDEX timeline ON asset(owner,taken,id)")
    op.execute("""CREATE TABLE resource(
      id TEXT PRIMARY KEY NOT NULL,batch TEXT REFERENCES batch(id),
      asset TEXT REFERENCES asset(id),local_id TEXT NOT NULL,version INTEGER NOT NULL,
      resource_key TEXT NOT NULL,role TEXT NOT NULL,name TEXT NOT NULL,media_type TEXT NOT NULL,
      position INTEGER NOT NULL,size INTEGER NOT NULL,digest TEXT NOT NULL,
      blob TEXT REFERENCES blob(id),upload TEXT REFERENCES upload(id),
      UNIQUE(asset,version,resource_key),UNIQUE(batch,local_id,resource_key))""")
    op.execute("CREATE INDEX resource_blob ON resource(blob)")
    op.execute("""CREATE TABLE collection(
      id TEXT PRIMARY KEY NOT NULL,owner TEXT NOT NULL REFERENCES account(id),
      source TEXT NOT NULL,local_id TEXT NOT NULL,kind TEXT NOT NULL,
      parent TEXT REFERENCES collection(id),title TEXT NOT NULL,position INTEGER NOT NULL,
      removed INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 1,
      UNIQUE(source,kind,local_id))""")
    op.execute(
        "CREATE INDEX collection_tree ON collection(owner,source,parent,position)"
    )
    op.execute("""CREATE TABLE member(
      album TEXT NOT NULL REFERENCES collection(id) ON DELETE CASCADE,
      asset TEXT NOT NULL REFERENCES asset(id),position INTEGER NOT NULL,
      PRIMARY KEY(album,asset))""")
    op.execute("CREATE INDEX member_asset ON member(asset)")


def downgrade():
    raise RuntimeError("请使用升级前快照恢复")
