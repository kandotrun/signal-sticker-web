import asyncio
import hashlib
import html
import json
import os
import re
import shutil
import sqlite3
import zipfile
import time
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel
from signalstickers_client import StickersClient
from signalstickers_client.models import LocalStickerPack, Sticker

JOB_DIR = Path(os.environ.get("JOB_DIR", "/tmp/sticker-jobs"))
JOB_TTL_SECONDS = int(os.environ.get("JOB_TTL_SECONDS", "86400"))
MAX_CONCURRENT_JOBS = int(os.environ.get("MAX_CONCURRENT_JOBS", "3"))
DEFAULT_EMOJI = os.environ.get("DEFAULT_EMOJI", "😀")
ALLOWED_ORIGINS = os.environ.get("CORS_ORIGINS", "http://localhost:3000").split(",")
STICKER_CONVERT_BIN = os.environ.get("STICKER_CONVERT_BIN", "sticker-convert")
SIGNAL_UUID = os.environ.get("SIGNAL_UUID")
SIGNAL_PASSWORD = os.environ.get("SIGNAL_PASSWORD")
DB_PATH = JOB_DIR / "gallery.sqlite3"

job_semaphore = asyncio.Semaphore(MAX_CONCURRENT_JOBS)


class ConvertRequest(BaseModel):
    line_url: str
    title: str | None = None
    author: str | None = None


class ConvertResponse(BaseModel):
    job_id: str
    status: str


class UploadRequest(BaseModel):
    default_emoji: str | None = None


class JobStatusResponse(BaseModel):
    job_id: str
    status: str
    message: str | None = None
    created_at: str
    updated_at: str
    title: str | None = None
    author: str | None = None
    line_url: str | None = None
    product_id: str | None = None
    cover_url: str | None = None
    sticker_count: int | None = None
    signal_url: str | None = None


class PreviewItem(BaseModel):
    index: int
    file_url: str


class PreviewResponse(BaseModel):
    job_id: str
    status: str
    count: int
    stickers: list[PreviewItem]


class GalleryItem(BaseModel):
    pack_id: str
    line_url: str
    title: str | None = None
    author: str | None = None
    cover_url: str | None = None
    download_url: str | None = None
    signal_url: str | None = None
    last_converted_at: str | None = None
    upload_count: int
    last_uploaded_at: str | None = None


class GalleryResponse(BaseModel):
    items: list[GalleryItem]


app = FastAPI()
app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip() for origin in ALLOWED_ORIGINS if origin.strip()],
    allow_credentials=True,
    allow_methods=["*"] ,
    allow_headers=["*"],
)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def job_path(job_id: str) -> Path:
    return JOB_DIR / job_id


def output_path(job_id: str) -> Path:
    return job_path(job_id) / "output"


def status_path(job_id: str) -> Path:
    return job_path(job_id) / "status.json"


def zip_path(job_id: str) -> Path:
    return job_path(job_id) / "output.zip"


def normalize_line_url(url: str) -> str:
    return url.strip()


def extract_product_id(url: str) -> str | None:
    match = re.search(r"product/(\d+)", url)
    if match:
        return match.group(1)
    match = re.search(r"line://shop/detail/(\d+)", url)
    if match:
        return match.group(1)
    if re.fullmatch(r"\d+", url):
        return url
    return None


def resolve_line_store_url(line_url: str) -> str | None:
    if re.fullmatch(r"\d+", line_url):
        return f"https://store.line.me/stickershop/product/{line_url}/ja"
    match = re.search(r"product/(\d+)", line_url)
    if match:
        return f"https://store.line.me/stickershop/product/{match.group(1)}/ja"
    match = re.search(r"line://shop/detail/(\d+)", line_url)
    if match:
        return f"https://store.line.me/stickershop/product/{match.group(1)}/ja"
    if line_url.startswith("http"):
        return line_url
    return None


def validate_line_url(url: str) -> None:
    if not url:
        raise HTTPException(status_code=400, detail="LINE URL is required")
    if re.fullmatch(r"\d+", url):
        return
    if url.startswith("line://"):
        return
    if not re.search(r"line\.me|store\.line\.me", url):
        raise HTTPException(status_code=400, detail="Invalid LINE URL")


def fetch_line_metadata(
    line_url: str,
) -> tuple[str | None, str | None, str | None, str | None]:
    resolved = resolve_line_store_url(line_url)
    if not resolved:
        return None, None, None, None
    request = urllib.request.Request(
        resolved,
        headers={
            "User-Agent": "Mozilla/5.0",
        },
    )
    with urllib.request.urlopen(request, timeout=15) as response:
        data = response.read()
    html_text = data.decode("utf-8", errors="ignore")

    title = None
    author = None
    cover_url = None

    title_match = re.search(
        r'<meta\s+property="og:title"\s+content="([^"]+)"',
        html_text,
        re.IGNORECASE,
    )
    if title_match:
        title = html.unescape(title_match.group(1)).strip()
    if not title:
        title_match = re.search(r"<title>([^<]+)</title>", html_text, re.IGNORECASE)
        if title_match:
            raw_title = html.unescape(title_match.group(1)).strip()
            title = re.sub(r"\s*-\s*LINE.*$", "", raw_title).strip()

    author_match = re.search(
        r'href="/stickershop/author/[^\"]+"[^>]*>([^<]+)</a>',
        html_text,
        re.IGNORECASE,
    )
    if author_match:
        author = html.unescape(author_match.group(1)).strip()

    image_match = re.search(
        r'<meta\s+property="og:image"\s+content="([^"]+)"',
        html_text,
        re.IGNORECASE,
    )
    if image_match:
        cover_url = html.unescape(image_match.group(1)).strip()
    if not cover_url:
        image_match = re.search(
            r"https://stickershop\.line-scdn\.net/stickershop/v1/product/\d+/LINEStorePC/main\.png[^\"\s]*",
            html_text,
            re.IGNORECASE,
        )
        if image_match:
            cover_url = html.unescape(image_match.group(0)).strip()

    return title or None, author or None, cover_url or None, resolved


def init_db() -> None:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS packs (
                pack_id TEXT PRIMARY KEY,
                line_url TEXT NOT NULL,
                product_id TEXT,
                title TEXT,
                author TEXT,
                cover_url TEXT,
                last_job_id TEXT,
                signal_url TEXT,
                created_at TEXT NOT NULL,
                last_converted_at TEXT,
                upload_count INTEGER NOT NULL DEFAULT 0,
                last_uploaded_at TEXT
            )
            """,
        )
        existing = {
            row[1] for row in conn.execute("PRAGMA table_info(packs)").fetchall()
        }
        if "last_job_id" not in existing:
            conn.execute("ALTER TABLE packs ADD COLUMN last_job_id TEXT")
        if "signal_url" not in existing:
            conn.execute("ALTER TABLE packs ADD COLUMN signal_url TEXT")
        conn.commit()
    finally:
        conn.close()


def pack_id_for(line_url: str, product_id: str | None) -> str:
    if product_id:
        return f"line:{product_id}"
    return hashlib.sha256(line_url.encode("utf-8")).hexdigest()


def record_conversion(
    line_url: str,
    product_id: str | None,
    title: str | None,
    author: str | None,
    cover_url: str | None,
    job_id: str,
) -> str:
    pack_id = pack_id_for(line_url, product_id)
    now = now_iso()
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            """
            INSERT INTO packs (
                pack_id, line_url, product_id, title, author, cover_url, last_job_id,
                created_at, last_converted_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(pack_id) DO UPDATE SET
                line_url = excluded.line_url,
                product_id = excluded.product_id,
                title = excluded.title,
                author = excluded.author,
                cover_url = excluded.cover_url,
                last_job_id = excluded.last_job_id,
                last_converted_at = excluded.last_converted_at
            """,
            (
                pack_id,
                line_url,
                product_id,
                title,
                author,
                cover_url,
                job_id,
                now,
                now,
            ),
        )
        conn.commit()
    finally:
        conn.close()
    return pack_id


def record_upload(pack_id: str, signal_url: str | None) -> None:
    now = now_iso()
    conn = sqlite3.connect(DB_PATH)
    try:
        conn.execute(
            """
            UPDATE packs
            SET upload_count = upload_count + 1,
                last_uploaded_at = ?,
                signal_url = ?
            WHERE pack_id = ?
            """,
            (now, signal_url, pack_id),
        )
        conn.commit()
    finally:
        conn.close()


def query_gallery(sql: str, params: tuple[Any, ...]) -> list[GalleryItem]:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute(sql, params).fetchall()
        return [
            GalleryItem(
                pack_id=row["pack_id"],
                line_url=row["line_url"],
                title=row["title"],
                author=row["author"],
                cover_url=row["cover_url"],
                download_url=(
                    f"/api/jobs/{row['last_job_id']}/download"
                    if row["last_job_id"]
                    else None
                ),
                signal_url=row["signal_url"],
                last_converted_at=row["last_converted_at"],
                upload_count=row["upload_count"],
                last_uploaded_at=row["last_uploaded_at"],
            )
            for row in rows
        ]
    finally:
        conn.close()


def get_signal_credentials() -> tuple[str, str]:
    if not SIGNAL_UUID or not SIGNAL_PASSWORD:
        raise HTTPException(
            status_code=500,
            detail="Signal credentials are not configured on the server",
        )
    return SIGNAL_UUID, SIGNAL_PASSWORD


def read_status(job_id: str) -> dict[str, Any]:
    path = status_path(job_id)
    if not path.exists():
        raise HTTPException(status_code=404, detail="Job not found")
    return json.loads(path.read_text())


def write_status(job_id: str, data: dict[str, Any]) -> None:
    job_path(job_id).mkdir(parents=True, exist_ok=True)
    status_path(job_id).write_text(json.dumps(data, ensure_ascii=False))


def update_status(job_id: str, **updates: Any) -> dict[str, Any]:
    data = read_status(job_id)
    data.update(updates)
    data["updated_at"] = now_iso()
    write_status(job_id, data)
    return data


def list_sticker_files(job_id: str) -> list[Path]:
    out_dir = output_path(job_id)
    if not out_dir.exists():
        return []
    files = [
        path
        for path in out_dir.rglob("*")
        if path.is_file()
        and path.suffix.lower() in {".webp", ".png", ".gif", ".apng"}
    ]
    return sorted(files, key=lambda path: path.name)


def list_output_files(job_id: str) -> list[Path]:
    out_dir = output_path(job_id)
    if not out_dir.exists():
        return []
    return [path for path in out_dir.rglob("*") if path.is_file()]


def ensure_zip(job_id: str) -> Path:
    out_dir = output_path(job_id)
    if not out_dir.exists():
        raise HTTPException(status_code=404, detail="Job output not found")
    files = list_output_files(job_id)
    if not files:
        raise HTTPException(status_code=404, detail="No files to download")
    destination = zip_path(job_id)
    if destination.exists():
        return destination
    with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED) as archive:
        for file in files:
            archive.write(file, file.relative_to(out_dir))
    return destination


async def run_conversion(
    job_id: str,
    line_url: str,
    title: str,
    author: str,
    product_id: str | None,
    cover_url: str | None,
    line_store_url: str,
) -> None:
    async with job_semaphore:
        try:
            update_status(job_id, status="downloading")
            out_dir = output_path(job_id)
            out_dir.mkdir(parents=True, exist_ok=True)
            update_status(job_id, status="converting")
            command = [
                STICKER_CONVERT_BIN,
                "--no-confirm",
                "--no-progress",
                "--download-line",
                line_url,
                "--output-dir",
                str(out_dir),
                "--title",
                title,
                "--author",
                author,
                "--preset",
                "signal",
            ]
            process = await asyncio.create_subprocess_exec(
                *command,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            stdout, stderr = await process.communicate()
            if process.returncode != 0:
                message = (stderr or stdout or b"").decode("utf-8", errors="ignore")
                update_status(job_id, status="failed", message=message.strip())
                return
            files = list_sticker_files(job_id)
            if not files:
                update_status(job_id, status="failed", message="No stickers generated")
                return
            record_conversion(
                line_store_url,
                product_id,
                title,
                author,
                cover_url,
                job_id,
            )
            update_status(
                job_id,
                status="converted",
                sticker_count=len(files),
            )
        except Exception as exc:
            update_status(job_id, status="failed", message=str(exc))


async def run_upload(job_id: str, signal_uuid: str, signal_password: str, default_emoji: str) -> None:
    try:
        status = read_status(job_id)
        current_status = status.get("status")
        if current_status not in {"converted", "uploading"}:
            update_status(
                job_id,
                status="failed",
                message=f"Job not ready for upload: {current_status}",
            )
            return
        files = list_sticker_files(job_id)
        if not files:
            update_status(job_id, status="failed", message="No stickers to upload")
            return
        update_status(job_id, status="uploading")
        pack = LocalStickerPack()
        pack.title = status.get("title") or "Signal Sticker Pack"
        pack.author = status.get("author") or ""

        for file in files:
            sticker = Sticker()
            sticker.id = pack.nb_stickers
            sticker.emoji = default_emoji
            sticker.image_data = file.read_bytes()
            pack._addsticker(sticker)

        cover = Sticker()
        cover.id = pack.nb_stickers
        cover.image_data = files[0].read_bytes()
        pack.cover = cover

        async with StickersClient(signal_uuid, signal_password) as client:
            pack_id, pack_key = await client.upload_pack(pack)

        signal_url = f"https://signal.art/addstickers/#pack_id={pack_id}&pack_key={pack_key}"
        update_status(job_id, status="completed", signal_url=signal_url)
        pack_id_value = status.get("pack_id")
        if not isinstance(pack_id_value, str):
            line_url = status.get("line_url")
            product_id = status.get("product_id")
            if isinstance(line_url, str):
                pack_id_value = pack_id_for(
                    line_url,
                    product_id if isinstance(product_id, str) else None,
                )
        if isinstance(pack_id_value, str):
            record_upload(pack_id_value, signal_url)
    except Exception as exc:
        update_status(job_id, status="failed", message=str(exc))


async def cleanup_loop() -> None:
    while True:
        await asyncio.sleep(600)
        now = time.time()
        if not JOB_DIR.exists():
            continue
        for path in JOB_DIR.iterdir():
            if not path.is_dir():
                continue
            status_file = path / "status.json"
            if not status_file.exists():
                continue
            try:
                data = json.loads(status_file.read_text())
                updated = datetime.fromisoformat(data.get("updated_at")).timestamp()
            except Exception:
                continue
            if now - updated > JOB_TTL_SECONDS:
                shutil.rmtree(path, ignore_errors=True)


@app.on_event("startup")
async def startup_event() -> None:
    JOB_DIR.mkdir(parents=True, exist_ok=True)
    init_db()
    asyncio.create_task(cleanup_loop())


@app.post("/api/convert", response_model=ConvertResponse)
async def start_convert(request: ConvertRequest) -> ConvertResponse:
    line_url = normalize_line_url(request.line_url)
    validate_line_url(line_url)
    resolved_title = request.title
    resolved_author = request.author
    fetched_title, fetched_author, cover_url, resolved_url = fetch_line_metadata(line_url)
    resolved_title = resolved_title or fetched_title or "LINE Sticker Pack"
    resolved_author = resolved_author or fetched_author or "LINE"
    line_store_url = resolved_url or line_url
    product_id = extract_product_id(line_store_url)
    pack_id = pack_id_for(line_store_url, product_id)
    job_id = uuid.uuid4().hex
    write_status(
        job_id,
        {
            "job_id": job_id,
            "status": "pending",
            "created_at": now_iso(),
            "updated_at": now_iso(),
            "title": resolved_title,
            "author": resolved_author,
            "line_url": line_store_url,
            "product_id": product_id,
            "cover_url": cover_url,
            "pack_id": pack_id,
        },
    )
    asyncio.create_task(
        run_conversion(
            job_id,
            line_url,
            resolved_title,
            resolved_author,
            product_id,
            cover_url,
            line_store_url,
        ),
    )
    return ConvertResponse(job_id=job_id, status="pending")


@app.get("/api/jobs/{job_id}", response_model=JobStatusResponse)
async def get_job(job_id: str) -> JobStatusResponse:
    data = read_status(job_id)
    return JobStatusResponse(**data)


@app.get("/api/jobs/{job_id}/preview", response_model=PreviewResponse)
async def get_preview(job_id: str) -> PreviewResponse:
    data = read_status(job_id)
    files = list_sticker_files(job_id)
    stickers = [
        PreviewItem(index=index, file_url=f"/api/jobs/{job_id}/files/{file.name}")
        for index, file in enumerate(files)
    ]
    return PreviewResponse(
        job_id=job_id,
        status=data.get("status", "unknown"),
        count=len(stickers),
        stickers=stickers,
    )


@app.get("/api/jobs/{job_id}/files/{filename}")
async def get_file(job_id: str, filename: str) -> FileResponse:
    files = list_sticker_files(job_id)
    target = next((file for file in files if file.name == filename), None)
    if not target:
        raise HTTPException(status_code=404, detail="File not found")
    return FileResponse(target)


@app.get("/api/jobs/{job_id}/download")
async def download_job(job_id: str) -> FileResponse:
    archive = ensure_zip(job_id)
    return FileResponse(
        archive,
        media_type="application/zip",
        filename=f"{job_id}.zip",
    )


@app.post("/api/jobs/{job_id}/upload", response_model=JobStatusResponse)
async def upload_job(job_id: str, request: UploadRequest) -> JobStatusResponse:
    data = read_status(job_id)
    if data.get("status") != "converted":
        raise HTTPException(status_code=400, detail="Job is not ready for upload")
    emoji = request.default_emoji or DEFAULT_EMOJI
    signal_uuid, signal_password = get_signal_credentials()
    asyncio.create_task(run_upload(job_id, signal_uuid, signal_password, emoji))
    updated = update_status(job_id, status="uploading")
    return JobStatusResponse(**updated)


@app.get("/api/gallery/recent", response_model=GalleryResponse)
async def get_recent(limit: int = Query(12, ge=1, le=50)) -> GalleryResponse:
    items = query_gallery(
        """
        SELECT pack_id, line_url, title, author, cover_url, last_converted_at,
               last_job_id, signal_url, upload_count, last_uploaded_at
        FROM packs
        WHERE last_converted_at IS NOT NULL
        ORDER BY last_converted_at DESC
        LIMIT ?
        """,
        (limit,),
    )
    return GalleryResponse(items=items)


@app.get("/api/gallery/ranking", response_model=GalleryResponse)
async def get_ranking(limit: int = Query(12, ge=1, le=50)) -> GalleryResponse:
    items = query_gallery(
        """
        SELECT pack_id, line_url, title, author, cover_url, last_converted_at,
               last_job_id, signal_url, upload_count, last_uploaded_at
        FROM packs
        WHERE upload_count > 0
        ORDER BY upload_count DESC, last_uploaded_at DESC
        LIMIT ?
        """,
        (limit,),
    )
    return GalleryResponse(items=items)


@app.get("/api/gallery/search", response_model=GalleryResponse)
async def search_gallery(
    q: str = Query(min_length=1),
    limit: int = Query(24, ge=1, le=50),
) -> GalleryResponse:
    pattern = f"%{q}%"
    items = query_gallery(
        """
        SELECT pack_id, line_url, title, author, cover_url, last_converted_at,
               last_job_id, signal_url, upload_count, last_uploaded_at
        FROM packs
        WHERE title LIKE ? OR author LIKE ?
        ORDER BY last_converted_at DESC
        LIMIT ?
        """,
        (pattern, pattern, limit),
    )
    return GalleryResponse(items=items)
