"use client";

import Image from "next/image";
import { useCallback, useEffect, useMemo, useState } from "react";

type JobStatus =
  | "pending"
  | "downloading"
  | "converting"
  | "converted"
  | "uploading"
  | "completed"
  | "failed";

type JobResponse = {
  job_id: string;
  status: JobStatus;
  message?: string | null;
  created_at: string;
  updated_at: string;
  title?: string | null;
  author?: string | null;
  line_url?: string | null;
  sticker_count?: number | null;
  signal_url?: string | null;
};

type PreviewItem = {
  index: number;
  file_url: string;
};

type PreviewResponse = {
  job_id: string;
  status: JobStatus;
  count: number;
  stickers: PreviewItem[];
};

type GalleryItem = {
  pack_id: string;
  line_url: string;
  title?: string | null;
  author?: string | null;
  cover_url?: string | null;
  download_url?: string | null;
  signal_url?: string | null;
  last_converted_at?: string | null;
  upload_count: number;
  last_uploaded_at?: string | null;
};

const translations = {
  ja: {
    languageLabel: "言語",
    languageJa: "日本語",
    languageEn: "English",
    heroTitle: "LINEスタンプをSignalへ",
    heroAccent: "ワンクリック変換",
    heroDescription:
      "LINEのスタンプURLを貼るだけで、Signal用ステッカーパックを作成します。変換後に自動でSignalへアップロードし、インストールリンクが生成されます。",
    formTitle: "変換フォーム",
    statusIdle: "待機",
    statusPending: "待機中",
    statusDownloading: "LINEから取得中",
    statusConverting: "変換中",
    statusConverted: "変換完了",
    statusUploading: "Signalにアップロード中",
    statusCompleted: "完了",
    statusFailed: "失敗",
    lineUrlLabel: "LINEスタンプURL",
    lineUrlPlaceholder: "https://store.line.me/stickershop/product/1234/ja",
    autoMeta: "タイトルと作者はLINEストアから自動取得します。",
    errorFetchJob: "ジョブ取得に失敗しました",
    errorStartConvert: "変換開始に失敗しました",
    errorStartUpload: "アップロード開始に失敗しました",
    errorGeneric: "失敗しました",
    startConvert: "変換してアップロード",
    startUpload: "Signalへアップロード",
    progressTitle: "進捗",
    installTitle: "Signalインストールリンク",
    openLink: "リンクを開く",
    copyLink: "クリップボードにコピー",
    previewTitle: "プレビュー",
    previewCountEmpty: "まだありません",
    previewCount: (count: number) => `${count}枚`,
    recentTitle: "最近の変換",
    recentEmpty: "まだありません",
    rankingTitle: "保存ランキング",
    rankingEmpty: "まだありません",
    searchTitle: "検索",
    searchPlaceholder: "タイトルまたは作者で検索",
    searchButton: "検索する",
    searchEmpty: "該当するスタンプがありません",
    lineStoreLink: "LINEストア",
    signalLink: "Signalへ追加",
    uploadCount: (count: number) => `保存 ${count}`,
  },
  en: {
    languageLabel: "Language",
    languageJa: "日本語",
    languageEn: "English",
    heroTitle: "Convert LINE Stickers to Signal",
    heroAccent: "One-click conversion",
    heroDescription:
      "Paste a LINE sticker URL to create a Signal sticker pack. It will automatically upload to Signal and generate an install link.",
    formTitle: "Conversion",
    statusIdle: "Idle",
    statusPending: "Pending",
    statusDownloading: "Downloading",
    statusConverting: "Converting",
    statusConverted: "Converted",
    statusUploading: "Uploading to Signal",
    statusCompleted: "Completed",
    statusFailed: "Failed",
    lineUrlLabel: "LINE Sticker URL",
    lineUrlPlaceholder: "https://store.line.me/stickershop/product/1234/ja",
    autoMeta: "Title and author are fetched from LINE Store automatically.",
    errorFetchJob: "Failed to fetch job status.",
    errorStartConvert: "Failed to start conversion.",
    errorStartUpload: "Failed to start upload.",
    errorGeneric: "Something went wrong.",
    startConvert: "Convert & upload",
    startUpload: "Upload to Signal",
    progressTitle: "Progress",
    installTitle: "Signal install link",
    openLink: "Open link",
    copyLink: "Copy to clipboard",
    previewTitle: "Preview",
    previewCountEmpty: "No items yet",
    previewCount: (count: number) => `${count} items`,
    recentTitle: "Recent conversions",
    recentEmpty: "No recent items",
    rankingTitle: "Top saved",
    rankingEmpty: "No ranked items",
    searchTitle: "Search",
    searchPlaceholder: "Search by title or author",
    searchButton: "Search",
    searchEmpty: "No matches found",
    lineStoreLink: "LINE Store",
    signalLink: "Add to Signal",
    uploadCount: (count: number) => `Saved ${count}`,
  },
} as const;

type Lang = keyof typeof translations;

export default function Home() {
  const apiBase = useMemo(
    () => process.env.NEXT_PUBLIC_API_BASE ?? "http://localhost:8000",
    [],
  );
  const [lang, setLang] = useState<Lang>("ja");
  const [lineUrl, setLineUrl] = useState("");
  const [job, setJob] = useState<JobResponse | null>(null);
  const [preview, setPreview] = useState<PreviewItem[]>([]);
  const [recent, setRecent] = useState<GalleryItem[]>([]);
  const [ranking, setRanking] = useState<GalleryItem[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<GalleryItem[]>([]);
  const [searchBusy, setSearchBusy] = useState(false);
  const [autoUploadJobId, setAutoUploadJobId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const t = translations[lang];

  const statusLabel = useMemo(() => {
    if (!job) return t.statusIdle;
    switch (job.status) {
      case "pending":
        return t.statusPending;
      case "downloading":
        return t.statusDownloading;
      case "converting":
        return t.statusConverting;
      case "converted":
        return t.statusConverted;
      case "uploading":
        return t.statusUploading;
      case "completed":
        return t.statusCompleted;
      case "failed":
        return t.statusFailed;
      default:
        return t.statusIdle;
    }
  }, [job, t]);

  const fetchStatus = useCallback(async (jobId: string) => {
    const response = await fetch(`${apiBase}/api/jobs/${jobId}`, {
      cache: "no-store",
    });
    if (!response.ok) {
      throw new Error(t.errorFetchJob);
    }
    const data = (await response.json()) as JobResponse;
    setJob(data);
    if (data.status === "failed") {
      setError(data.message ?? t.errorGeneric);
    }
  }, [apiBase, t.errorFetchJob, t.errorGeneric]);

  const fetchPreview = useCallback(async (jobId: string) => {
    const response = await fetch(`${apiBase}/api/jobs/${jobId}/preview`, {
      cache: "no-store",
    });
    if (!response.ok) {
      return;
    }
    const data = (await response.json()) as PreviewResponse;
    setPreview(data.stickers);
  }, [apiBase]);

  const fetchRecent = useCallback(async () => {
    const response = await fetch(`${apiBase}/api/gallery/recent`, {
      cache: "no-store",
    });
    if (!response.ok) return;
    const data = (await response.json()) as { items: GalleryItem[] };
    setRecent(data.items);
  }, [apiBase]);

  const fetchRanking = useCallback(async () => {
    const response = await fetch(`${apiBase}/api/gallery/ranking`, {
      cache: "no-store",
    });
    if (!response.ok) return;
    const data = (await response.json()) as { items: GalleryItem[] };
    setRanking(data.items);
  }, [apiBase]);

  useEffect(() => {
    if (!job?.job_id) return;
    if (job.status === "completed" || job.status === "failed") return;
    const timer = window.setInterval(() => {
      fetchStatus(job.job_id).catch(() => undefined);
      if (job.status === "converted" || job.status === "uploading") {
        fetchPreview(job.job_id).catch(() => undefined);
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [fetchPreview, fetchStatus, job?.job_id, job?.status]);

  useEffect(() => {
    if (!job?.job_id) return;
    if (
      job.status === "converted" ||
      job.status === "uploading" ||
      job.status === "completed"
    ) {
      fetchPreview(job.job_id).catch(() => undefined);
      fetchRecent().catch(() => undefined);
      fetchRanking().catch(() => undefined);
    }
  }, [fetchPreview, fetchRanking, fetchRecent, job?.job_id, job?.status]);


  useEffect(() => {
    fetchRecent().catch(() => undefined);
    fetchRanking().catch(() => undefined);
  }, [fetchRanking, fetchRecent]);

  const startConvert = async () => {
    setBusy(true);
    setError(null);
    setPreview([]);
    try {
      const response = await fetch(`${apiBase}/api/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          line_url: lineUrl,
        }),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.detail ?? t.errorStartConvert);
      }
      const data = (await response.json()) as { job_id: string };
      setAutoUploadJobId(data.job_id);
      await fetchStatus(data.job_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.errorGeneric);
    } finally {
      setBusy(false);
    }
  };

  const startUpload = useCallback(async () => {
    if (!job?.job_id) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`${apiBase}/api/jobs/${job.job_id}/upload`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.detail ?? t.errorStartUpload);
      }
      const data = (await response.json()) as JobResponse;
      setJob(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : t.errorGeneric);
    } finally {
      setBusy(false);
    }
  }, [apiBase, job?.job_id, t.errorGeneric, t.errorStartUpload]);

  useEffect(() => {
    if (!autoUploadJobId || !job?.job_id) return;
    if (job.job_id !== autoUploadJobId) return;
    if (job.status === "failed") {
      setAutoUploadJobId(null);
      return;
    }
    if (job.status === "converted" && !busy) {
      setAutoUploadJobId(null);
      startUpload().catch(() => undefined);
    }
  }, [autoUploadJobId, busy, job?.job_id, job?.status, startUpload]);

  const runSearch = async () => {
    if (!searchQuery.trim()) {
      setSearchResults([]);
      return;
    }
    setSearchBusy(true);
    try {
      const response = await fetch(
        `${apiBase}/api/gallery/search?q=${encodeURIComponent(searchQuery)}`,
        { cache: "no-store" },
      );
      if (!response.ok) {
        return;
      }
      const data = (await response.json()) as { items: GalleryItem[] };
      setSearchResults(data.items);
    } finally {
      setSearchBusy(false);
    }
  };

  const copySignalUrl = async () => {
    if (!job?.signal_url) return;
    await navigator.clipboard.writeText(job.signal_url);
  };

  return (
    <div className="relative min-h-screen overflow-hidden bg-[#f7f2ea] text-zinc-950">
      <div className="absolute inset-0 -z-10">
        <div className="absolute -left-40 top-[-10%] h-96 w-96 rounded-full bg-[#ffd7b5] blur-3xl" />
        <div className="absolute right-[-20%] top-20 h-[28rem] w-[28rem] rounded-full bg-[#cde7ff] blur-3xl" />
        <div className="absolute bottom-[-20%] left-1/3 h-[30rem] w-[30rem] rounded-full bg-[#ffeecf] blur-3xl" />
      </div>

      <main className="mx-auto flex w-full max-w-5xl flex-col gap-10 px-6 pb-24 pt-16">
        <header className="flex flex-col gap-6">
          <div className="flex items-center justify-end">
            <div className="flex items-center gap-1 rounded-full border border-zinc-200 bg-white/80 p-1 text-xs text-zinc-600">
              <span className="px-2 text-[10px] uppercase tracking-[0.3em] text-zinc-400">
                {t.languageLabel}
              </span>
              <button
                type="button"
                onClick={() => setLang("ja")}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                  lang === "ja"
                    ? "bg-zinc-900 text-white"
                    : "text-zinc-500 hover:text-zinc-900"
                }`}
              >
                {t.languageJa}
              </button>
              <button
                type="button"
                onClick={() => setLang("en")}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                  lang === "en"
                    ? "bg-zinc-900 text-white"
                    : "text-zinc-500 hover:text-zinc-900"
                }`}
              >
                {t.languageEn}
              </button>
            </div>
          </div>
          <h1 className="text-4xl font-semibold leading-tight sm:text-5xl">
            {t.heroTitle}
            <span className="block text-[#c25d1a]">{t.heroAccent}</span>
          </h1>
          <p className="max-w-2xl text-base leading-7 text-zinc-600">
            {t.heroDescription}
          </p>
        </header>

        <section className="grid gap-6 lg:grid-cols-[1.2fr_0.8fr]">
          <div className="rounded-3xl border border-white/80 bg-white/80 p-6 shadow-[0_20px_60px_-40px_rgba(0,0,0,0.35)] backdrop-blur">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold">{t.formTitle}</h2>
              <span className="rounded-full bg-zinc-100 px-3 py-1 text-xs text-zinc-500">
                {statusLabel}
              </span>
            </div>

            <div className="mt-6 flex flex-col gap-5">
              <label className="flex flex-col gap-2 text-sm text-zinc-600">
                {t.lineUrlLabel}
                <input
                  value={lineUrl}
                  onChange={(event) => setLineUrl(event.target.value)}
                  placeholder={t.lineUrlPlaceholder}
                  className="h-11 rounded-xl border border-zinc-200 bg-white px-4 text-sm text-zinc-900 focus:border-[#c25d1a] focus:outline-none"
                />
              </label>
              <p className="text-xs text-zinc-500">
                {t.autoMeta}
              </p>
            </div>

            {error && (
              <div className="mt-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600">
                {error}
              </div>
            )}

            <div className="mt-6 flex flex-col gap-3">
              <button
                type="button"
                onClick={startConvert}
                disabled={busy || !lineUrl}
                className="w-full rounded-full bg-[#c25d1a] px-6 py-3 text-sm font-semibold text-white transition hover:bg-[#a64e18] disabled:cursor-not-allowed disabled:opacity-60"
              >
                {t.startConvert}
              </button>
            </div>
          </div>

          <aside className="flex flex-col gap-6">
            <div className="rounded-3xl border border-white/80 bg-white/80 p-6 shadow-[0_20px_60px_-40px_rgba(0,0,0,0.35)] backdrop-blur">
              <h3 className="text-lg font-semibold">{t.progressTitle}</h3>
              <div className="mt-4 text-sm text-zinc-500">{statusLabel}</div>
              <div className="mt-4 h-2 w-full rounded-full bg-zinc-100">
                <div
                  className="h-full rounded-full bg-[#c25d1a] transition-all"
                  style={{
                    width: job
                      ? job.status === "completed"
                        ? "100%"
                        : job.status === "converted"
                          ? "70%"
                          : job.status === "uploading"
                            ? "85%"
                            : job.status === "converting"
                              ? "45%"
                              : job.status === "downloading"
                                ? "25%"
                                : "10%"
                      : "0%",
                  }}
                />
              </div>
            {job?.signal_url && (
              <div className="mt-6 rounded-2xl border border-[#ffd9bf] bg-[#fff6ef] p-4 text-sm text-zinc-700">
                <div className="font-semibold">{t.installTitle}</div>
                <a
                  href={job.signal_url}
                  target="_blank"
                  rel="noreferrer"
                  className="mt-2 block break-all text-[#c25d1a]"
                >
                  {job.signal_url}
                </a>
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={copySignalUrl}
                    className="inline-flex items-center justify-center rounded-full border border-[#c25d1a] px-3 py-1 text-xs font-semibold text-[#c25d1a]"
                  >
                    {t.copyLink}
                  </button>
                  <a
                    href={job.signal_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center justify-center rounded-full bg-[#c25d1a] px-3 py-1 text-xs font-semibold text-white"
                  >
                    {t.openLink}
                  </a>
                </div>
              </div>
            )}
          </div>

          </aside>
        </section>

        <section className="grid gap-6 lg:grid-cols-2">
          <div className="rounded-3xl border border-white/80 bg-white/80 p-6 shadow-[0_20px_60px_-40px_rgba(0,0,0,0.35)] backdrop-blur">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold">{t.recentTitle}</h3>
            </div>
            {recent.length === 0 ? (
              <p className="mt-4 text-xs text-zinc-500">{t.recentEmpty}</p>
            ) : (
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {recent.map((item) => (
                  <div
                    key={item.pack_id}
                    className="flex gap-3 rounded-2xl border border-zinc-100 bg-white/70 p-3"
                  >
                    <div className="h-16 w-16 overflow-hidden rounded-xl border border-zinc-100 bg-zinc-50">
                      {item.cover_url ? (
                        <Image
                          src={item.cover_url}
                          alt={item.title ?? "sticker"}
                          width={128}
                          height={128}
                          className="h-full w-full object-cover"
                          unoptimized
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-xs text-zinc-400">
                          --
                        </div>
                      )}
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div
                        className="text-sm font-semibold leading-snug text-zinc-800"
                        style={{
                          display: "-webkit-box",
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: "vertical",
                          overflow: "hidden",
                        }}
                      >
                        {item.title ?? "-"}
                      </div>
                      <div className="truncate text-xs text-zinc-500">
                        {item.author ?? "-"}
                      </div>
                      <a
                        href={item.line_url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs font-semibold text-[#c25d1a]"
                      >
                        {t.lineStoreLink}
                      </a>
                      {item.signal_url ? (
                        <a
                          href={item.signal_url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs font-semibold text-zinc-700"
                        >
                          {t.signalLink}
                        </a>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-3xl border border-white/80 bg-white/80 p-6 shadow-[0_20px_60px_-40px_rgba(0,0,0,0.35)] backdrop-blur">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold">{t.rankingTitle}</h3>
            </div>
            {ranking.length === 0 ? (
              <p className="mt-4 text-xs text-zinc-500">{t.rankingEmpty}</p>
            ) : (
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {ranking.map((item) => (
                  <div
                    key={item.pack_id}
                    className="flex gap-3 rounded-2xl border border-zinc-100 bg-white/70 p-3"
                  >
                    <div className="h-16 w-16 overflow-hidden rounded-xl border border-zinc-100 bg-zinc-50">
                      {item.cover_url ? (
                        <Image
                          src={item.cover_url}
                          alt={item.title ?? "sticker"}
                          width={128}
                          height={128}
                          className="h-full w-full object-cover"
                          unoptimized
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-xs text-zinc-400">
                          --
                        </div>
                      )}
                    </div>
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <div
                        className="text-sm font-semibold leading-snug text-zinc-800"
                        style={{
                          display: "-webkit-box",
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: "vertical",
                          overflow: "hidden",
                        }}
                      >
                        {item.title ?? "-"}
                      </div>
                      <div className="truncate text-xs text-zinc-500">
                        {item.author ?? "-"}
                      </div>
                      <div className="text-xs font-semibold text-zinc-500">
                        {t.uploadCount(item.upload_count)}
                      </div>
                      <a
                        href={item.line_url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs font-semibold text-[#c25d1a]"
                      >
                        {t.lineStoreLink}
                      </a>
                      {item.signal_url ? (
                        <a
                          href={item.signal_url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-xs font-semibold text-zinc-700"
                        >
                          {t.signalLink}
                        </a>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className="rounded-3xl border border-white/80 bg-white/80 p-6 shadow-[0_20px_60px_-40px_rgba(0,0,0,0.35)] backdrop-blur">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-lg font-semibold">{t.searchTitle}</h3>
            <div className="flex w-full flex-wrap gap-2 sm:w-auto">
              <input
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder={t.searchPlaceholder}
                className="h-11 w-full rounded-xl border border-zinc-200 bg-white px-4 text-sm text-zinc-900 focus:border-[#c25d1a] focus:outline-none sm:w-72"
              />
              <button
                type="button"
                onClick={runSearch}
                disabled={searchBusy}
                className="h-11 rounded-full bg-zinc-900 px-5 text-xs font-semibold text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {t.searchButton}
              </button>
            </div>
          </div>
          {searchResults.length === 0 && searchQuery.trim() ? (
            <p className="mt-4 text-xs text-zinc-500">{t.searchEmpty}</p>
          ) : null}
          {searchResults.length > 0 ? (
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {searchResults.map((item) => (
                <div
                  key={item.pack_id}
                  className="flex gap-3 rounded-2xl border border-zinc-100 bg-white/70 p-3"
                >
                  <div className="h-16 w-16 overflow-hidden rounded-xl border border-zinc-100 bg-zinc-50">
                    {item.cover_url ? (
                      <Image
                        src={item.cover_url}
                        alt={item.title ?? "sticker"}
                        width={128}
                        height={128}
                        className="h-full w-full object-cover"
                        unoptimized
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-xs text-zinc-400">
                        --
                      </div>
                    )}
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div
                      className="text-sm font-semibold leading-snug text-zinc-800"
                      style={{
                        display: "-webkit-box",
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                      }}
                    >
                      {item.title ?? "-"}
                    </div>
                    <div className="truncate text-xs text-zinc-500">
                      {item.author ?? "-"}
                    </div>
                    <a
                      href={item.line_url}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs font-semibold text-[#c25d1a]"
                    >
                      {t.lineStoreLink}
                    </a>
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </section>

        <section className="rounded-3xl border border-white/80 bg-white/80 p-6 shadow-[0_20px_60px_-40px_rgba(0,0,0,0.35)] backdrop-blur">
          <div className="flex items-center justify-between">
            <h3 className="text-lg font-semibold">{t.previewTitle}</h3>
            <span className="text-xs text-zinc-500">
              {preview.length > 0
                ? t.previewCount(preview.length)
                : t.previewCountEmpty}
            </span>
          </div>
          <div className="mt-4 grid grid-cols-3 gap-4 sm:grid-cols-4 md:grid-cols-6">
            {preview.map((item) => (
              <div
                key={item.index}
                className="aspect-square overflow-hidden rounded-2xl border border-zinc-100 bg-white"
              >
                <Image
                  src={`${apiBase}${item.file_url}`}
                  alt={`sticker-${item.index}`}
                  width={240}
                  height={240}
                  className="h-full w-full object-contain"
                  unoptimized
                />
              </div>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
