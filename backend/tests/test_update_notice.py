"""Only SuperAdmins are told about newer releases, and each dismisses the banner per version."""
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.api.v1 import system
from app.core.security import create_access_token
from app.db.session import get_db
from app.models.notice_dismissal import NoticeDismissal
from app.models.user import UserRole
from tests.app_helpers import add_user, memory_factory


@pytest.fixture
def env(monkeypatch):
    factory = memory_factory()
    checks: list[int] = []
    state = {"latest": "1.8.5", "checks": checks, "factory": factory}

    def latest():
        checks.append(1)
        return state["latest"]

    monkeypatch.setattr(system, "_fetch_latest_version", latest)
    monkeypatch.setattr(system, "installed_app_version", lambda _configured=None: "1.8.4")
    monkeypatch.setattr(system, "changelog_for_installed_version", lambda *_a, **_k: [])
    app = FastAPI()
    app.include_router(system.router, prefix="/api/v1")

    def override_db():
        with factory() as db:
            yield db

    app.dependency_overrides[get_db] = override_db
    with factory() as db:
        for name, role in (("root", UserRole.SUPER_ADMIN), ("second", UserRole.SUPER_ADMIN), ("admin", UserRole.NETWORK_ADMIN), ("viewer", UserRole.VIEWER)):
            user = add_user(db, name, role)
            state[name] = {"Authorization": f"Bearer {create_access_token(user.id, {"tv": user.token_version})}"}
        db.commit()
    state["client"] = TestClient(app)
    return state


def version(env, who=None):
    response = env["client"].get("/api/v1/system/version", headers=env[who] if who else {})
    assert response.status_code == 200
    return response.json()


def dismiss(env, who, value="1.8.5"):
    return env["client"].post("/api/v1/system/version/dismiss", json={"version": value}, headers=env[who] if who else {}).status_code


def test_a_super_admin_sees_the_new_release(env):
    seen = version(env, "root")
    assert (seen["current"], seen["latest"], seen["up_to_date"], seen["update_dismissed"]) == ("1.8.4", "1.8.5", False, False)
    assert seen["release_url"].endswith("/v1.8.5")


@pytest.mark.parametrize("who", ["admin", "viewer", None])
def test_everyone_else_sees_only_the_installed_version(env, who):
    seen = version(env, who)
    assert seen["current"] == "1.8.4"
    assert seen["latest"] is None
    assert "1.8.5" not in str(seen)
    assert env["checks"] == []


def test_a_bad_token_still_gets_the_installed_version(env):
    response = env["client"].get("/api/v1/system/version", headers={"Authorization": "Bearer nope"})
    assert response.status_code == 200
    assert response.json()["latest"] is None


def test_dismissing_is_per_person_and_per_release(env):
    assert dismiss(env, "root") == 204
    assert dismiss(env, "root") == 204
    seen = version(env, "root")
    assert seen["update_dismissed"] is True
    assert seen["latest"] == "1.8.5" and seen["up_to_date"] is False
    assert version(env, "second")["update_dismissed"] is False
    with env["factory"]() as db:
        assert db.scalar(select(func.count()).select_from(NoticeDismissal)) == 1
    env["latest"] = "1.9.0"
    assert version(env, "root")["update_dismissed"] is False


def test_only_super_admins_can_dismiss_and_only_real_versions(env):
    assert dismiss(env, "viewer") == 403
    assert dismiss(env, "admin") == 403
    assert dismiss(env, None) == 401
    assert dismiss(env, "root", "latest; drop") == 422
