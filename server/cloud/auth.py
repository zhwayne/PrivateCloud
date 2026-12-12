import hashlib
import secrets
import time
from collections import deque
from dataclasses import dataclass
from threading import Lock
from typing import Annotated
from uuid import uuid4

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy import text

from .database import transaction

router = APIRouter(prefix="/api/v1")
hasher = PasswordHasher()
COOKIE = "pc_session"


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def create_account(engine, password):
    if not 12 <= len(password) <= 256:
        raise ValueError("密码需 12 到 256 个字符")
    password_hash = hasher.hash(password)
    with transaction(engine, write=True) as s:
        if s.scalar(text("SELECT count(*) FROM account")):
            raise RuntimeError("账户已存在")
        owner = uuid4().hex
        s.execute(
            text("INSERT INTO account VALUES(:id,:password)"),
            {"id": owner, "password": password_hash},
        )
        return owner


class Login(BaseModel):
    password: SecretStr = Field(max_length=256)


class DeviceLogin(Login):
    label: str = Field(min_length=1, max_length=80)


class Refresh(BaseModel):
    device_id: str = Field(max_length=64)
    refresh_token: SecretStr = Field(max_length=128)


@dataclass(frozen=True)
class Principal:
    owner: str
    device: str | None
    token: str


class LoginGate:
    def __init__(self):
        self.attempts = deque()
        self.lock = Lock()

    def authenticate(self, engine, body):
        # 限制同时执行的 Argon2 校验数，避免并发登录叠加内存开销。
        with self.lock:
            now = time.monotonic()
            while self.attempts and now - self.attempts[0] >= 60:
                self.attempts.popleft()
            if len(self.attempts) >= 5:
                raise HTTPException(429, headers={"Retry-After": "60"})
            self.attempts.append(now)
            with transaction(engine) as s:
                account = s.execute(text("SELECT * FROM account")).one_or_none()
            if account:
                try:
                    hasher.verify(account.password, body.password.get_secret_value())
                except VerifyMismatchError:
                    raise HTTPException(401) from None
                self.attempts.pop()
                return account.id
            raise HTTPException(401)


def check_origin(request):
    if request.headers.getlist("origin") != [request.app.state.origin]:
        raise HTTPException(403)


def principal(request: Request):
    cookie = request.cookies.get(COOKIE)
    headers = request.headers.getlist("authorization")
    # 拒绝同时携带两类凭证，避免浏览器会话与设备身份混用。
    if headers and (
        cookie or len(headers) != 1 or not headers[0].startswith("Bearer ")
    ):
        raise HTTPException(403)
    if cookie:
        if request.method not in ("GET", "HEAD"):
            check_origin(request)
            if not secrets.compare_digest(
                request.headers.get("x-csrf-token", "").encode(),
                digest("csrf:" + cookie).encode(),
            ):
                raise HTTPException(403)
        raw = cookie
    elif headers:
        raw = headers[0][7:]
    else:
        raise HTTPException(401)
    token = digest(raw)
    with transaction(request.app.state.engine) as s:
        row = s.execute(
            text(
                "SELECT owner,device FROM login WHERE token=:token AND expires>:now AND revoked IS NULL"
            ),
            {"token": token, "now": int(time.time())},
        ).first()
    if not row or bool(row.device) != bool(headers):
        raise HTTPException(401)
    return Principal(row.owner, row.device, token)


User = Annotated[Principal, Depends(principal)]


def require_web(user: User):
    if user.device:
        raise HTTPException(403)
    return user


WebUser = Annotated[Principal, Depends(require_web)]


@router.post("/sessions")
def login(request: Request, response: Response, body: Login):
    check_origin(request)
    if "authorization" in request.headers:
        raise HTTPException(403)
    engine = request.app.state.engine
    owner = request.app.state.gate.authenticate(engine, body)
    raw = secrets.token_urlsafe(32)
    now = int(time.time())
    with transaction(engine, write=True) as s:
        old = request.cookies.get(COOKIE)
        if old:
            s.execute(
                text(
                    "UPDATE login SET revoked=:now WHERE token=:old AND device IS NULL"
                ),
                {"now": now, "old": digest(old)},
            )
        s.execute(
            text(
                "INSERT INTO login(token,owner,expires) VALUES(:token,:owner,:expires)"
            ),
            {"token": digest(raw), "owner": owner, "expires": now + 43200},
        )
    response.set_cookie(
        COOKIE,
        raw,
        secure=request.app.state.origin.startswith("https://"),
        httponly=True,
        samesite="strict",
        max_age=43200,
    )
    return {"csrf_token": digest("csrf:" + raw)}


@router.get("/sessions/current")
def current(request: Request, user: WebUser):
    return {
        "owner": user.owner,
        "csrf_token": digest("csrf:" + request.cookies[COOKIE]),
    }


@router.delete("/sessions/current", status_code=204)
def logout(request: Request, response: Response, user: User):
    with transaction(request.app.state.engine, write=True) as s:
        s.execute(
            text("UPDATE login SET revoked=:now WHERE token=:token"),
            {"now": int(time.time()), "token": user.token},
        )
    if not user.device:
        response.delete_cookie(COOKIE)


def no_browser(request):
    if (
        "origin" in request.headers
        or "cookie" in request.headers
        or "authorization" in request.headers
    ):
        raise HTTPException(403)


def issue(engine, device, *, owner=None, label=None, old=None):
    raw = secrets.token_urlsafe(32)
    refresh = secrets.token_urlsafe(48)
    now = int(time.time())
    params = {
        "token": digest(raw),
        "refresh": digest(refresh),
        "device": device,
        "owner": owner,
        "label": label,
        "expires": now + 900,
        "until": now + 2592000,
        "now": now,
        "old": old,
    }
    with transaction(engine, write=True) as s:
        if owner:
            s.execute(
                text("""INSERT INTO login(token,owner,device,label,expires,refresh,refresh_until)
            VALUES(:token,:owner,:device,:label,:expires,:refresh,:until)"""),
                params,
            )
        else:
            # 用旧刷新摘要作更新条件，并发刷新只有一个请求能换到新凭证。
            updated = s.execute(
                text("""UPDATE login SET token=:token,refresh=:refresh,expires=:expires,refresh_until=:until
                WHERE device=:device AND refresh=:old AND refresh_until>:now AND revoked IS NULL"""),
                params,
            )
            if not updated.rowcount:
                raise HTTPException(401)
    return {
        "device_id": device,
        "access_token": raw,
        "refresh_token": refresh,
        "expires_in": 900,
    }


@router.post("/device-sessions")
def register(request: Request, body: DeviceLogin):
    no_browser(request)
    engine = request.app.state.engine
    owner = request.app.state.gate.authenticate(engine, body)
    return issue(engine, uuid4().hex, owner=owner, label=body.label)


@router.post("/device-sessions/refresh")
def rotate(request: Request, body: Refresh):
    no_browser(request)
    return issue(
        request.app.state.engine,
        body.device_id,
        old=digest(body.refresh_token.get_secret_value()),
    )


@router.get("/device-sessions")
def devices(request: Request, user: WebUser):
    with transaction(request.app.state.engine) as s:
        return {
            "items": [
                dict(row)
                for row in s.execute(
                    text(
                        "SELECT device AS device_id,label FROM login WHERE owner=:owner AND device IS NOT NULL AND revoked IS NULL"
                    ),
                    {"owner": user.owner},
                ).mappings()
            ]
        }


@router.delete("/device-sessions/{device}", status_code=204)
def revoke(request: Request, device: str, user: WebUser):
    with transaction(request.app.state.engine, write=True) as s:
        result = s.execute(
            text("UPDATE login SET revoked=:now WHERE device=:device AND owner=:owner"),
            {"now": int(time.time()), "device": device, "owner": user.owner},
        )
        if not result.rowcount:
            raise HTTPException(404)
