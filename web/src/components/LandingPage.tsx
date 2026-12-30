import "@fontsource-variable/jetbrains-mono/wght.css";
import "./landing.css";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowRight, LayoutGrid } from "lucide-react";
import { enterLandingTheme } from "@/lib/appearance";
import { setLocale, t, useLocale } from "@/lib/i18n";
import { goToSignedOut } from "@/lib/signed-out-nav";
import { CopyLine, landingMcpUrl } from "./LandingCopyUrl";
import { GuestButton, LANDING_REPO_URL } from "./LandingGuestButton";
import { illustrations, LandingStory, stories, type Story } from "./LandingStory";

const chapters = ["cover", ...stories] as const;
type Chapter = (typeof chapters)[number];

function scrollBehavior() {
  return matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
}

function show(id: Chapter | "mcp") {
  const target = document.getElementById(id);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ behavior: scrollBehavior() });
}

function useChapters() {
  const [current, setCurrent] = useState<Chapter>("cover");
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const reader = ref.current;
    const first = reader?.querySelector<HTMLElement>(".chapter");
    if (!reader || !first) return;
    let height = first.clientHeight;
    let position = 0;
    let anchor = 0;
    let timer: number | undefined;
    let touching = false;

    const settle = () => {
      if (height !== reader.clientHeight) return;
      const top = reader.scrollTop;
      if (top >= stories.length * height) return;
      const distance = top - anchor * height;
      const target =
        Math.abs(distance) < height / 2 && Math.abs(distance) >= 32
          ? anchor + Math.sign(distance)
          : Math.round(top / height);
      if (Math.abs(target * height - top) > 1) reader.scrollTo({ top: target * height, behavior: scrollBehavior() });
    };

    // Browsers can fire scrollend for each wheel tick. Wait for the whole
    // gesture, including inertia, before moving to the nearest story.
    const onScroll = () => {
      window.clearTimeout(timer);
      if (!height || height !== first.clientHeight) return;
      const top = Math.max(0, reader.scrollTop);
      position = top / height;
      const nearest = Math.min(stories.length, Math.round(position));
      if (Math.abs(top - nearest * height) <= 1 || top >= stories.length * height) anchor = nearest;
      setCurrent(chapters[Math.floor((top + reader.clientHeight * 0.08) / height)] ?? "studio");
      reader.style.setProperty("--header-offset", Math.min(0, stories.length * height - top) + "px");
      if (!touching) timer = window.setTimeout(settle, 170);
    };
    const start = () => {
      touching = true;
      window.clearTimeout(timer);
    };
    const end = () => {
      touching = false;
      onScroll();
    };
    const resize = new ResizeObserver(() => {
      const next = first.clientHeight;
      if (!next || next === height) return;
      // Resizing may already have clamped scrollTop against the new document
      // height. Use the last position measured before the resize.
      height = next;
      reader.scrollTop = position > stories.length ? position * height : Math.round(position) * height;
      onScroll();
    });
    resize.observe(first);
    reader.addEventListener("scroll", onScroll);
    reader.addEventListener("touchstart", start, { passive: true });
    reader.addEventListener("touchend", end);
    reader.addEventListener("touchcancel", end);
    return () => {
      window.clearTimeout(timer);
      resize.disconnect();
      reader.removeEventListener("scroll", onScroll);
      reader.removeEventListener("touchstart", start);
      reader.removeEventListener("touchend", end);
      reader.removeEventListener("touchcancel", end);
    };
  }, []);
  return { current, ref };
}

/** The public home page for signed-out visitors at "/". */
export function LandingPage() {
  const locale = useLocale();
  const { current, ref } = useChapters();
  useLayoutEffect(() => enterLandingTheme(), []);
  return (
    <div className="landing" lang={locale} ref={ref} tabIndex={0}>
      <LandingHeader current={current} />
      <main>
        {chapters.map((id, index) => (
          <section
            key={id}
            className={`chapter ${id}`}
            id={id}
            tabIndex={-1}
            aria-labelledby={`heading-${id}`}
            onFocus={({ target, currentTarget }) => {
              if (target === currentTarget || !target.matches(":focus-visible")) return;
              // `current` follows the scroll position, so it still names this story while an earlier
              // scroll back to the cover is under way. Go by where the story actually is instead.
              const reader = ref.current;
              const offset = reader ? currentTarget.getBoundingClientRect().top - reader.getBoundingClientRect().top : 0;
              if (current !== id || Math.abs(offset) > 1) {
                if (reader) {
                  // A smooth scroll still under way (for example back to the cover) carries on after a
                  // programmatic jump and would drag the focused story away again. Taking the reader out
                  // of layout for a moment ends it; done within this task, nothing is painted in between.
                  const top = reader.scrollTop;
                  const display = reader.style.display;
                  reader.style.display = "none";
                  reader.getBoundingClientRect();
                  reader.style.display = display;
                  reader.scrollTop = top;
                  reader.scrollTo({ top: top + offset, behavior: "instant" });
                } else currentTarget.scrollIntoView({ behavior: "instant" });
              }
            }}
          >
            <div className="story">
              <div className="surface" aria-hidden="true">
                {id === "bbq" && <div className="cloth" />}
              </div>
              <div className="layout">
                {id === "cover" ? <Cover /> : <LandingStory story={id} />}
                <div className="start">
                  <GuestButton />
                  <span>{t("landing.free", locale)}</span>
                </div>
              </div>
              <NextButton next={stories[index]} />
            </div>
          </section>
        ))}
      </main>
      <LandingFooter />
    </div>
  );
}

function LandingHeader({ current }: { current: Chapter }) {
  const locale = useLocale();
  const other = locale === "es" ? "en" : "es";
  return (
    <header className={current}>
      <nav aria-label={t("landing.nav", locale)}>
        <button type="button" className="logo" onClick={() => show("cover")}>
          A1
        </button>
        {current === "cover" ? (
          <>
            <a href={LANDING_REPO_URL} target="_blank" rel="noreferrer">
              GitHub
            </a>
            <button type="button" onClick={() => show("mcp")}>
              MCP
            </button>
          </>
        ) : (
          <button type="button" className="allstories" onClick={() => show("cover")}>
            <LayoutGrid aria-hidden="true" />
            {t("landing.all", locale)}
          </button>
        )}
        <button type="button" aria-label={t("landing.switchLanguageLabel", locale)} onClick={() => setLocale(other)}>
          {other.toUpperCase()}
        </button>
        <button type="button" className="login" onClick={() => goToSignedOut("/login")}>
          {t("landing.signIn", locale)}
          <ArrowRight aria-hidden="true" />
        </button>
      </nav>
    </header>
  );
}

function Cover() {
  const locale = useLocale();
  return (
    <>
      <div className="summary">
        <h1 id="heading-cover">
          {t("landing.title", locale)} <br />
          <em>{t("landing.emphasis", locale)}</em>
        </h1>
        <p>{t("landing.subtitle", locale)}</p>
      </div>
      <div className="cards">
        {stories.map((id) => (
          <button key={id} type="button" className={`post ${id}`} onClick={() => show(id)}>
            <span className="art">{id !== "trip" && <img src={`/landing/${illustrations[id]}.svg`} alt="" />}</span>
            <span className="cap">
              {t(`landing.${id}.card`, locale)}
              <ArrowRight aria-hidden="true" />
            </span>
          </button>
        ))}
      </div>
    </>
  );
}

function NextButton({ next }: { next: Story | undefined }) {
  const locale = useLocale();
  const label = next ? t(`landing.${next}.project`, locale) : t("landing.all", locale);
  return (
    <button
      type="button"
      className="go"
      onClick={() => show(next ?? "cover")}
      aria-label={next ? `${t("landing.next", locale)}, ${label}` : label}
    >
      <span className="preview" aria-hidden="true" />
      {label}
      <ArrowRight aria-hidden="true" />
    </button>
  );
}

function LandingFooter() {
  const locale = useLocale();
  const line = "landing-mono rounded-lg bg-white/75 p-3";
  return (
    <footer id="mcp" tabIndex={-1}>
      <div className="mx-auto flex max-w-4xl flex-col gap-3 px-6 py-12">
        <h2 className="text-2xl font-semibold">{t("landing.mcp", locale)}</h2>
        <CopyLine className={line} text={landingMcpUrl()} />
        <CopyLine className={line} prefix="$" text={`claude mcp add --transport http a1-todo ${landingMcpUrl()}`} />
        <div className="mt-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-3 text-sm">
          <span>A1 Todo · {t("landing.footer.made", locale)}</span>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            <a href={LANDING_REPO_URL}>GitHub</a>
            <a href={`${LANDING_REPO_URL}/blob/main/LICENSE`}>{t("landing.footer.license", locale)}</a>
            <a href={`/privacy.html#${locale}`}>{t("landing.footer.privacy", locale)}</a>
            <a href={`/support.html#${locale}`}>{t("landing.footer.support", locale)}</a>
            <a href="mailto:hello@cientocincostudio.com">{t("landing.footer.contact", locale)}</a>
          </div>
        </div>
      </div>
    </footer>
  );
}
