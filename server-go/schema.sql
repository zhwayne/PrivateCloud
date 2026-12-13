CREATE TABLE volume(signature TEXT PRIMARY KEY NOT NULL);
CREATE TABLE alembic_version (
	version_num VARCHAR(32) NOT NULL,
	CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num)
);
-- migration 0002
CREATE TABLE upload(
      id TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL, target TEXT NOT NULL,
      size INTEGER NOT NULL CHECK(size>=0), offset INTEGER NOT NULL DEFAULT 0 CHECK(offset BETWEEN 0 AND size),
      digest TEXT, expires INTEGER NOT NULL, result TEXT,
      state TEXT NOT NULL DEFAULT 'open' CHECK(state IN
        ('open','publishing','conflict','completed','cancelled','corrupt','expired'))
    );
CREATE INDEX upload_expiry ON upload(state,expires);
CREATE TABLE chunk(
      upload_id TEXT NOT NULL REFERENCES upload(id), start INTEGER NOT NULL,
      length INTEGER NOT NULL CHECK(length>0), digest TEXT NOT NULL,
      PRIMARY KEY(upload_id,start)
    );
CREATE TABLE blob(
      id TEXT PRIMARY KEY NOT NULL REFERENCES upload(id), size INTEGER NOT NULL,
      digest TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('ready','missing','deleting'))
    );
-- migration 0003
CREATE TABLE account(id TEXT PRIMARY KEY NOT NULL, password TEXT NOT NULL);
CREATE TABLE login(
        token TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL REFERENCES account(id),
        device TEXT UNIQUE, label TEXT, expires INTEGER NOT NULL,
        refresh TEXT UNIQUE, refresh_until INTEGER, revoked INTEGER
    );
-- migration 0004
CREATE TABLE node(
        id TEXT PRIMARY KEY NOT NULL,owner TEXT NOT NULL REFERENCES account(id),
        parent TEXT REFERENCES node(id),name TEXT NOT NULL,name_key TEXT NOT NULL,
        blob TEXT REFERENCES blob(id), revision INTEGER NOT NULL DEFAULT 1,
        trashed INTEGER, created INTEGER NOT NULL,
        CHECK(parent IS NOT NULL OR (id=owner AND blob IS NULL AND trashed IS NULL))
    );
CREATE UNIQUE INDEX active_name ON node(owner,parent,name_key) WHERE trashed IS NULL;
CREATE INDEX blob_refs ON node(blob);
CREATE INDEX trash_time ON node(owner,trashed);
INSERT INTO node(id,owner,name,name_key,created) SELECT id,id,'','',unixepoch() FROM account;
CREATE TRIGGER account_root AFTER INSERT ON account BEGIN
        INSERT INTO node(id,owner,name,name_key,created) VALUES(NEW.id,NEW.id,'','',unixepoch()); END;
CREATE TABLE replay(
        owner TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL,
        PRIMARY KEY(owner,scope,key));
-- migration 0005
CREATE TABLE preview(
        blob TEXT PRIMARY KEY NOT NULL REFERENCES blob(id) ON DELETE CASCADE,
        state TEXT NOT NULL CHECK(state IN ('pending','running','ready','failed')),
        attempts INTEGER NOT NULL DEFAULT 0);
INSERT INTO preview(blob,state) SELECT id,'pending' FROM blob WHERE state='ready';
CREATE TRIGGER queue_preview AFTER INSERT ON blob BEGIN
        INSERT INTO preview(blob,state) VALUES(NEW.id,'pending'); END;
-- migration 0006
CREATE TABLE batch(
      id TEXT PRIMARY KEY NOT NULL,owner TEXT NOT NULL REFERENCES account(id),
      device TEXT NOT NULL,epoch TEXT NOT NULL,client_id TEXT NOT NULL,
      manifest TEXT NOT NULL,sequence INTEGER,completed INTEGER,
      UNIQUE(device,epoch,client_id),UNIQUE(device,epoch,sequence));
CREATE TABLE asset(
      id TEXT PRIMARY KEY NOT NULL,owner TEXT NOT NULL REFERENCES account(id),
      source TEXT NOT NULL,local_id TEXT NOT NULL,kind TEXT NOT NULL,
      version INTEGER NOT NULL,metadata TEXT NOT NULL,taken TEXT,
      removed INTEGER NOT NULL DEFAULT 0,favorite INTEGER NOT NULL DEFAULT 0,
      revision INTEGER NOT NULL DEFAULT 1, UNIQUE(source,local_id));
CREATE INDEX timeline ON asset(owner,taken,id);
CREATE TABLE resource(
      id TEXT PRIMARY KEY NOT NULL,batch TEXT REFERENCES batch(id),
      asset TEXT REFERENCES asset(id),local_id TEXT NOT NULL,version INTEGER NOT NULL,
      resource_key TEXT NOT NULL,role TEXT NOT NULL,name TEXT NOT NULL,media_type TEXT NOT NULL,
      position INTEGER NOT NULL,size INTEGER NOT NULL,digest TEXT NOT NULL,
      blob TEXT REFERENCES blob(id),upload TEXT REFERENCES upload(id),
      UNIQUE(asset,version,resource_key),UNIQUE(batch,local_id,resource_key));
CREATE INDEX resource_blob ON resource(blob);
CREATE TABLE collection(
      id TEXT PRIMARY KEY NOT NULL,owner TEXT NOT NULL REFERENCES account(id),
      source TEXT NOT NULL,local_id TEXT NOT NULL,kind TEXT NOT NULL,
      parent TEXT REFERENCES collection(id),title TEXT NOT NULL,position INTEGER NOT NULL,
      removed INTEGER NOT NULL DEFAULT 0,revision INTEGER NOT NULL DEFAULT 1,
      UNIQUE(source,kind,local_id));
CREATE INDEX collection_tree ON collection(owner,source,parent,position);
CREATE TABLE member(
      album TEXT NOT NULL REFERENCES collection(id) ON DELETE CASCADE,
      asset TEXT NOT NULL REFERENCES asset(id),position INTEGER NOT NULL,
      PRIMARY KEY(album,asset));
CREATE INDEX member_asset ON member(asset);
-- migration 0007
CREATE TABLE backup_record(
        snapshot TEXT PRIMARY KEY NOT NULL, files INTEGER NOT NULL,
        same_volume INTEGER NOT NULL, issues INTEGER NOT NULL);
-- migration 0008
CREATE TABLE account_profile(
    owner TEXT PRIMARY KEY NOT NULL REFERENCES account(id),
    username TEXT NOT NULL,
    name_key TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL CHECK(role IN ('admin','user')),
    enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
    CHECK(role!='admin' OR enabled=1)
);
CREATE UNIQUE INDEX single_admin ON account_profile(role) WHERE role='admin';
-- 旧版只支持单账户。若旧库意外含多个主体，唯一约束让整个升级回滚。
INSERT INTO account_profile(owner,username,name_key,role) SELECT id,'admin','admin','admin' FROM account;
-- migration 0009
ALTER TABLE asset ADD COLUMN trashed INTEGER NOT NULL DEFAULT 0 CHECK(trashed>=-1);
ALTER TABLE asset ADD COLUMN caption TEXT NOT NULL DEFAULT '' CHECK(length(caption)<=2048);
CREATE INDEX asset_trash ON asset(owner,trashed);
CREATE TABLE album_cover(
 album TEXT PRIMARY KEY NOT NULL, asset TEXT NOT NULL,
 FOREIGN KEY(album,asset) REFERENCES member(album,asset) ON DELETE CASCADE
);
CREATE INDEX member_order ON member(album,position,asset DESC);

-- migration 0010
ALTER TABLE asset ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1));
ALTER TABLE asset ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0 CHECK(hidden IN (0,1));
ALTER TABLE asset ADD COLUMN adjusted_taken TEXT;
CREATE INDEX library_visible ON asset(owner,trashed,hidden,archived,coalesce(adjusted_taken,taken,''),id);

-- migration 0011
-- 预览派生尺寸：网格缩略图不再复用 1600 像素大图，按档位单独生成并可长期缓存。
CREATE TABLE preview_variant(
    blob TEXT NOT NULL REFERENCES blob(id) ON DELETE CASCADE,
    size INTEGER NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','running','ready','failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(blob,size)
);
