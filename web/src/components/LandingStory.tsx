import { LANDING_REPO_URL } from "./LandingGuestButton";
import { useState } from "react";
import {
  ArrowRight,
  CircleCheckBig,
  Flame,
  CodeXml,
  Lightbulb,
  Link2,
  Mountain,
  RotateCcw,
  StickyNote,
} from "lucide-react";
import { t, useLocale, type I18nKey } from "@/lib/i18n";

export const stories = ["bbq", "trip", "build", "studio"] as const;
export type Story = (typeof stories)[number];
export const illustrations = { bbq: "ice", trip: "plane", build: "bulb", studio: "laptop" };
const icons = { bbq: Flame, trip: Mountain, build: Lightbulb, studio: CodeXml };
const group = { bbq: "LFV", trip: "JMV", build: "VM", studio: "LFV" };
const tabs = [
  ["tasks", CircleCheckBig, "search.groupTasks"],
  ["notes", StickyNote, "nav.notes"],
  ["links", Link2, "nav.links"],
] as const;
type Tab = (typeof tabs)[number][0];

const maps = "https://www.google.com/maps/search/";
const links: Record<Story, [I18nKey, string][]> = {
  bbq: [
    ["landing.bbq.link", maps + "venta+de+hielo/"],
    ["landing.bbq.more", maps + "panader%C3%ADas/"],
  ],
  trip: [
    ["landing.trip.link", "https://www.argentina.gob.ar/parquesnacionales/nahuelhuapi"],
    ["landing.trip.more", "https://barilocheturismo.gob.ar/"],
  ],
  build: [
    ["landing.build.link", maps + "ferreteria/"],
    ["landing.build.more", maps + "iluminacion/"],
  ],
  studio: [["landing.studio.link", LANDING_REPO_URL]],
};

type Example = { tab: Tab; mine: boolean; expanded: boolean; done: boolean[] };
function initialState(story: Story): Example {
  const tab: Tab = story === "build" ? "notes" : "tasks";
  return { tab, mine: false, expanded: true, done: [story === "studio", true, false] };
}

function message(story: Story, { done, mine, tab }: Example): [I18nKey, I18nKey] {
  const count = done.filter(Boolean).length;
  if (story === "studio") {
    if (count === done.length) return ["landing.studio.done", "landing.studio.doneBody"];
    return [count === 2 ? "landing.studio.lead" : "landing.studio.pending", "landing.studio.body"];
  }
  if (story === "build") {
    const lead = count === done.length ? "landing.build.done" : "landing.build.lead";
    if (done.every((checked, i) => checked === (i === 1))) return [lead, "landing.build.body"];
    return [lead, tab === "notes" ? "landing.build.tasks" : "landing.build.notes"];
  }
  if (done[0]) return [`landing.${story}.done`, `landing.${story}.doneBody`];
  if (mine) return [`landing.${story}.mine`, `landing.${story}.mineBody`];
  return [`landing.${story}.lead`, `landing.${story}.body`];
}

// All example state stays here. In the remodel, Notes and Tasks share one checklist.
export function LandingStory({ story }: { story: Story }) {
  const locale = useLocale();
  const [example, setExample] = useState(() => initialState(story));
  const update = (patch: Partial<Example>) => setExample((prev) => ({ ...prev, ...patch }));
  const [lead, body] = message(story, example);
  const Icon = icons[story];
  const project = t(`landing.${story}.project`, locale);
  const reset = t("landing.reset", locale);
  return (
    <>
      <div className="words">
        <div className={`copy ${story}-copy`}>
          <h2 id={`heading-${story}`}>
            {t(`landing.${story}.title`, locale)} <br />
            <em>{t(`landing.${story}.emphasis`, locale)}</em>
          </h2>
          <div aria-live="polite" aria-atomic="true">
            <h3>{t(lead, locale)}</h3>
            <p>{t(body, locale)}</p>
          </div>
        </div>
      </div>
      <div className={`drawing ${example.mine ? "mine" : ""}`}>
        <img src={`/landing/${illustrations[story]}.svg`} alt="" />
      </div>
      <section className="demo" aria-label={`${t("landing.example", locale)} · ${project}`}>
        <div className="project">
          <Icon aria-hidden="true" className="pic" />
          <h3>{project}</h3>
          <div aria-hidden="true" className="people">
            {group[story].split("").map((letter) => (
              <span key={letter}>{letter}</span>
            ))}
          </div>
        </div>
        <div className="tabs">
          {tabs.map(([tab, Symbol, label]) => (
            <button key={tab} type="button" aria-pressed={example.tab === tab} onClick={() => update({ tab })}>
              <Symbol aria-hidden="true" />
              {t(label, locale)}
            </button>
          ))}
          <button
            type="button"
            className="reset"
            aria-label={reset}
            title={reset}
            onClick={() => setExample(initialState(story))}
          >
            <RotateCcw aria-hidden="true" />
          </button>
        </div>
        <div className="panel">
          <ExamplePanel story={story} example={example} update={update} />
        </div>
        <p className="example-label">{t("landing.example", locale)}</p>
      </section>
    </>
  );
}

type PanelProps = { story: Story; example: Example; update: (patch: Partial<Example>) => void };
function ExamplePanel(props: PanelProps) {
  const locale = useLocale();
  const {
    story,
    example: { tab, done, expanded },
    update,
  } = props;
  if (tab === "links")
    return (
      <div className="links">
        {links[story].map(([label, href]) => (
          <a key={label} href={href} target="_blank" rel="noopener noreferrer">
            <Link2 aria-hidden="true" />
            {t(label, locale)}
            <ArrowRight aria-hidden="true" />
          </a>
        ))}
      </div>
    );
  if (tab === "notes")
    return (
      <div className="notes">
        <h4>{t(`landing.${story}.note`, locale)}</h4>
        {story === "build" ? <Checklist {...props} /> : <p>{t(`landing.${story}.text`, locale)}</p>}
      </div>
    );
  if (story !== "studio") return <Checklist {...props} />;
  const count = done.filter(Boolean).length;
  return (
    <>
      <div className={`parent ${count === done.length ? "ready" : ""}`}>
        <span aria-hidden="true" className="checkmark" />
        <b>{t("landing.studio.parent", locale)}</b>
        <button
          type="button"
          className="progress"
          aria-expanded={expanded}
          onClick={() => update({ expanded: !expanded })}
        >
          {count}/{done.length}
        </button>
      </div>
      {expanded && (
        <div className="sublist">
          <Checklist {...props} />
        </div>
      )}
    </>
  );
}

const fields = ["first", "second", "third"] as const;
function Checklist({ story, example: { done, mine }, update }: PanelProps) {
  const locale = useLocale();
  return fields.map((field, index) => (
    <div key={field} className="row">
      <button
        type="button"
        className="task"
        aria-pressed={done[index]}
        onClick={() => update({ done: done.map((value, i) => (i === index ? !value : value)) })}
      >
        <i aria-hidden="true" />
        {t(`landing.${story}.${field}`, locale)}
      </button>
      {(story === "bbq" || story === "trip") && (
        <Assignment story={story} index={index} mine={mine} toggle={() => update({ mine: !mine })} />
      )}
    </div>
  ));
}

function Assignment({
  story,
  index,
  mine,
  toggle,
}: {
  story: "bbq" | "trip";
  index: number;
  mine: boolean;
  toggle: () => void;
}) {
  const locale = useLocale();
  const names = story === "bbq" ? ["Lu", "Fran"] : ["Juli", "Maga"];
  if (index > 0) return <span className="person">{names[index - 1]}</span>;
  return (
    <button
      type="button"
      className="claim"
      aria-pressed={mine}
      onClick={toggle}
      aria-label={mine ? t("landing.release", locale) : t(`landing.${story}.claim`, locale)}
    >
      {mine ? t("landing.you", locale) + " ×" : t(`landing.${story}.claim`, locale) + " +"}
    </button>
  );
}
