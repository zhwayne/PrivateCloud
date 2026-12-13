"""使用内存 SQLite 校验与 Go 服务端共用的修订及回退保护。"""
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine

folder = Path(__file__).resolve().parent
config = Config()
config.set_main_option("script_location", str(folder))
base = (folder.parent / "schema.sql").read_text().split("-- migration 0009")[0]
with create_engine("sqlite://").begin() as db:
    db.connection.driver_connection.executescript(base)
    db.exec_driver_sql("INSERT INTO alembic_version VALUES ('0008')")
    db.exec_driver_sql("INSERT INTO account VALUES ('owner', 'fixture')")
    db.exec_driver_sql(
        "INSERT INTO asset(id,owner,source,local_id,kind,version,metadata) "
        "VALUES ('a','owner','device','local','photo',1,'{}')"
    )
    config.attributes["connection"] = db
    command.upgrade(config, "head")
    assert db.exec_driver_sql("SELECT caption,trashed,hidden,archived FROM asset").one() == ("", 0, 0, 0)
    command.downgrade(config, "0008")
    command.upgrade(config, "head")
    assert db.exec_driver_sql("SELECT version_num FROM alembic_version").scalar() == "0011"
    command.downgrade(config, "0010")
    assert not db.exec_driver_sql("SELECT name FROM sqlite_master WHERE name='preview_variant'").all()
    command.upgrade(config, "head")
    db.exec_driver_sql("SELECT blob,size FROM preview_variant")
    assert not db.exec_driver_sql("PRAGMA foreign_key_check").all()
    db.exec_driver_sql("UPDATE asset SET hidden=1")
    try:
        command.downgrade(config, "0009")
    except RuntimeError as error:
        assert "升级前快照" in str(error)
    else:
        raise AssertionError("不应丢弃隐藏标志")
    db.exec_driver_sql("UPDATE asset SET hidden=0,trashed=-1")
    try:
        command.downgrade(config, "0008")
    except RuntimeError as error:
        assert "升级前快照" in str(error)
    else:
        raise AssertionError("不应丢弃删除标记")
