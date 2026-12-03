"""Run the MediaFlow v1 HTTP and storage acceptance checks against a local Compose deployment."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import subprocess
import time
from urllib.error import HTTPError
from urllib.parse import quote, urlsplit
from urllib.request import Request, urlopen
from uuid import uuid4


class LocalDeployment:
    def __init__(self, project, directory):
        envfile = directory / f"{project}.env"
        self.settings = dict(line.split("=", 1) for line in envfile.read_text(encoding="utf-8-sig").splitlines()
                             if line.strip() and not line.lstrip().startswith("#"))
        self.origin = "http://127.0.0.1:" + self.settings["MEDIAFLOW_API_PORT"]
        self.compose = ("docker", "compose", "-f", str(Path(__file__).with_name("compose.yml")),
                        "--env-file", str(envfile), "-p", project)

    def request(self, method, path, expected, token=None, body=None, key=None):
        headers = {}
        if token:
            headers["Authorization"] = "Bearer " + token
        if key:
            headers["Idempotency-Key"] = key
        if body is not None:
            headers["Content-Type"] = "application/json"
        target = Request(self.origin + path, data=json.dumps(body).encode() if body is not None else None,
                         headers=headers, method=method)
        try:
            with urlopen(target, timeout=55) as response:
                status, raw = response.status, response.read()
        except HTTPError as error:
            status, raw = error.code, error.read()
        if status != expected:
            raise AssertionError(f"{method} {path} returned {status}, expected {expected}: {raw[:300]!r}")
        return json.loads(raw) if raw else None

    def login(self, user):
        return self.request("POST", "/api/v1/auth/login", 200,
                            body={"username": user, "password": self.settings[f"MEDIAFLOW_{user.upper()}_PASSWORD"]})["accessToken"]

    def video(self, token):
        return self.request("POST", "/api/v1/videos", 201, token, {"title": "MediaFlow smoke"}, str(uuid4()))["videoId"]

    def upload(self, token, video, payload):
        return self.request("POST", f"/api/v1/videos/{video}/uploads", 201, token,
                            {"mediaType": "video/mp4", "sizeBytes": len(payload)}, str(uuid4()))

    def complete(self, token, session, expected=200):
        return self.request("POST", f"/api/v1/uploads/{session['uploadId']}/complete", expected, token)

    def put(self, session, content, expected=200):
        headers = {"Content-Type": "video/mp4"}
        headers.update({name: ", ".join(values) for name, values in session["requiredHeaders"].items()})
        target = Request(session["uploadUrl"], data=content, headers=headers, method="PUT")
        try:
            with urlopen(target, timeout=15) as response:
                status = response.status
        except HTTPError as error:
            status = error.code
        assert status == expected, f"MinIO PUT returned {status}, expected {expected}"

    def assert_version(self, session, version, payload):
        parsed = urlsplit(session["uploadUrl"])
        url = f"{parsed.scheme}://{parsed.netloc}{parsed.path}?versionId={quote(version)}"
        credentials = self.settings["MEDIAFLOW_S3_ACCESS_KEY"] + ":" + self.settings["MEDIAFLOW_S3_SECRET_KEY"]
        result = subprocess.run(["curl", "--silent", "--show-error", "--fail", "--aws-sigv4", "aws:amz:us-east-1:s3",
                                 "--config", "-", url], input=f'user = "{credentials}"\n'.encode(),
                                capture_output=True, check=True, timeout=15)
        assert result.stdout == payload, "MinIO returned different bytes for the confirmed object version"


def verify_expiry(deployment, creator):
    payload = b"expiry-check"
    video = deployment.video(creator)
    session = deployment.upload(creator, video, payload)
    time.sleep(6)
    deployment.put(session, payload, 403)
    assert deployment.complete(creator, session, 410)["code"] == "upload_expired"
    assert deployment.upload(creator, video, payload)["uploadId"] != session["uploadId"]
    print("Expired MinIO signature and API session rejected. A replacement session can be created.")


def verify_version_and_ownership(deployment, creator, viewer):
    payload = b"mediaflow-smoke-fixture"
    key = str(uuid4())
    video = deployment.request("POST", "/api/v1/videos", 201, creator, {"title": "Upload smoke"}, key)
    assert deployment.request("POST", "/api/v1/videos", 201, creator, {"title": "Upload smoke"}, key) == video
    assert deployment.request("POST", "/api/v1/videos", 409, creator,
                              {"title": "Key conflict"}, key)["code"] == "idempotency_conflict"
    video_path = f"/api/v1/videos/{video['videoId']}"
    upload_body = {"mediaType": "video/mp4", "sizeBytes": len(payload)}
    deployment.request("GET", video_path, 404, viewer)
    deployment.request("POST", video_path + "/uploads", 404, viewer, upload_body, str(uuid4()))
    upload_key = str(uuid4())
    session = deployment.request("POST", video_path + "/uploads", 201, creator, upload_body, upload_key)
    replay = deployment.request("POST", video_path + "/uploads", 201, creator, upload_body, upload_key)
    assert replay["uploadId"] == session["uploadId"] and replay["expiresAt"] == session["expiresAt"]
    deployment.complete(viewer, session, 404)
    assert deployment.complete(creator, session, 409)["code"] == "object_missing"
    deployment.put(session, payload[:-1])
    assert deployment.complete(creator, session, 409)["code"] == "object_mismatch"
    assert deployment.request("GET", video_path, 200, creator)["status"] == "PENDING_UPLOAD"
    deployment.put(session, payload)
    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _: deployment.complete(creator, session), range(2)))
    saved = results[0]
    assert results[1] == saved and saved["sourceVersion"]
    deployment.put(session, b"x" * len(payload))
    assert deployment.complete(creator, session) == saved
    assert deployment.request("GET", video_path, 200, creator)["status"] == "UPLOADED"
    deployment.assert_version(session, saved["sourceVersion"], payload)
    print("Verified login, ownership, idempotency, missing and mismatched objects, and immutable versioned confirmation.")
    return video_path, session, saved, payload


def verify_competing_sessions(deployment, creator):
    payload = b"two-competing-sessions"
    video = deployment.video(creator)
    sessions = [deployment.upload(creator, video, payload) for _ in range(2)]
    for session in sessions:
        deployment.put(session, payload)

    def attempt(session):
        try:
            deployment.complete(creator, session)
            return "accepted"
        except AssertionError as error:
            if 'already_uploaded' in str(error):
                return "already_uploaded"
            raise

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(attempt, sessions)) == ["accepted", "already_uploaded"]
    print("Concurrent confirmations across separate sessions selected exactly one source.")


def verify_outage(deployment, creator):
    payload = b"storage-outage"
    video = deployment.video(creator)
    session = deployment.upload(creator, video, payload)
    deployment.put(session, payload)
    subprocess.run([*deployment.compose, "stop", "minio"], check=True)
    try:
        assert deployment.complete(creator, session, 503)["code"] == "storage_unavailable"
        assert deployment.request("GET", f"/api/v1/videos/{video}", 200, creator)["status"] == "PENDING_UPLOAD"
    finally:
        subprocess.run([*deployment.compose, "up", "-d", "--wait", "--wait-timeout", "90", "--no-build", "minio"],
                       check=True)
    assert deployment.complete(creator, session)["status"] == "UPLOADED"
    print("MinIO failure preserved pending state and the request succeeded after recovery.")


def verify_expired_token(deployment):
    token = deployment.login("viewer")
    token_hash = hashlib.sha256(token.encode()).hexdigest()
    sql = f"UPDATE auth_sessions SET expires_at = CURRENT_TIMESTAMP - INTERVAL 1 SECOND WHERE token_hash = UNHEX('{token_hash}')"
    subprocess.run([*deployment.compose, "exec", "-T", "mysql", "sh", "-c",
                    'MYSQL_PWD="$MYSQL_PASSWORD" mysql -u "$MYSQL_USER" mediaflow -e "$1"', "sh", sql], check=True)
    deployment.request("GET", "/api/v1/videos/unknown", 401, token)
    print("Expired credential rejected.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", choices=("mediaflow-release", "mediaflow-release-bench"), default="mediaflow-release")
    parser.add_argument("--data-root", type=Path, default=Path(__file__).resolve().parent.parent / ".mediaflow-data")
    parser.add_argument("--recreate", action="store_true")
    parser.add_argument("--expire-short", action="store_true", help="Requires the benchmark deployment with a 5-second TTL.")
    parser.add_argument("--faults", action="store_true", help="Stop and restart only the isolated benchmark MinIO.")
    args = parser.parse_args()
    if (args.faults or args.expire_short) and args.project != "mediaflow-release-bench":
        parser.error("Fault and expiry tests target only mediaflow-release-bench.")
    deployment = LocalDeployment(args.project, args.data_root)
    assert deployment.request("GET", "/actuator/health", 200)["status"] == "UP"
    creator, viewer = deployment.login("creator"), deployment.login("viewer")
    deployment.request("POST", "/api/v1/auth/login", 401, body={"username": "creator", "password": "incorrect"})
    deployment.request("GET", "/api/v1/videos/unknown", 401)
    if args.expire_short:
        verify_expiry(deployment, creator)
        return
    video, session, saved, payload = verify_version_and_ownership(deployment, creator, viewer)
    verify_competing_sessions(deployment, creator)
    if args.project == "mediaflow-release":
        deployment.request("PUT", "/internal/benchmarks/uploads/unknown/content", 404, creator)
        print("The API relay route is unavailable in the default deployment.")
    if args.faults:
        verify_outage(deployment, creator)
        verify_expired_token(deployment)
    if args.recreate:
        subprocess.run([*deployment.compose, "up", "-d", "--force-recreate", "--wait", "--wait-timeout", "150",
                        "--no-build"], check=True)
        assert deployment.request("GET", video, 200, creator)["status"] == "UPLOADED"
        assert deployment.complete(creator, session) == saved
        deployment.assert_version(session, saved["sourceVersion"], payload)
        print("Container recreation retained the account session, video state and original object bytes.")


if __name__ == "__main__":
    main()
