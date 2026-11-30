import { useId, useState, type ReactNode } from "react";
import { ArrowRightIcon } from "lucide-react";
import { GuestUpgradeForm } from "@/components/GuestUpgradeForm";
import { Button } from "@/components/ui/button";
import { APP_ICON_URL } from "@/lib/env";
import { t, tf, type I18nKey, useLocale } from "@/lib/i18n";
import { useIsMobile } from "@/lib/media";
import { actions, useStore } from "@/lib/store";

type Section = { title: I18nKey; body: I18nKey; example: ReactNode };

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex min-w-6 justify-center rounded-md border bg-[var(--app-surface)] px-1.5 py-0.5 font-mono text-[0.6875rem] text-muted-foreground">
      {children}
    </kbd>
  );
}

/** A static stand-in for a task row, so an example looks like the app rather than a bullet. */
function TaskRowMock({ children }: { children: ReactNode }) {
  return (
    <div className="flex max-w-sm items-center gap-3 rounded-lg border bg-[var(--app-surface)] px-3 py-2.5 text-sm">
      <span aria-hidden="true" className="size-4 shrink-0 rounded-full border-[1.5px] border-muted-foreground/50" />
      <span className="min-w-0 truncate">{children}</span>
    </div>
  );
}

/**
 * Full-page welcome shown once, right after "Try it as a guest" creates a brand-new account, in
 * place of the app. A page rather than a dialog so it reads as part of getting started instead of
 * something to dismiss. Two steps: what's worth knowing, then claiming the account (skippable).
 * Only the middle scrolls; the heading and the footer's next step stay put.
 */
export function GuestOnboarding() {
  const [step, setStep] = useState<"features" | "claim">("features");
  return step === "features" ? <FeaturesStep onContinue={() => setStep("claim")} /> : <ClaimStep />;
}

const finish = () => actions.setOnboardingOpen(false);

/** Fixed heading, scrolling body, fixed footer. */
function OnboardingShell({
  heading,
  footer,
  children,
}: {
  heading: ReactNode;
  footer: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="flex h-full flex-col bg-[var(--app-canvas)]">
      <header className="shrink-0 px-5 pt-[max(2rem,env(safe-area-inset-top))] md:px-10 md:pt-16">
        <div className="mx-auto w-full max-w-2xl">{heading}</div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain touch-pan-y px-5 [-webkit-overflow-scrolling:touch] [mask-image:linear-gradient(to_bottom,transparent,black_1.5rem,black_calc(100%-1.5rem),transparent)] md:px-10">
        <div className="mx-auto w-full max-w-2xl py-6 md:py-8">{children}</div>
      </div>
      <footer className="shrink-0 border-t bg-[var(--app-canvas)] px-5 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-10 md:py-5">
        <div className="mx-auto flex w-full max-w-2xl items-center justify-between gap-4">{footer}</div>
      </footer>
    </main>
  );
}

function Heading({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <img src={APP_ICON_URL} alt="" className="size-8 md:size-9" />
      <h1 className="mt-6 text-[1.75rem] leading-tight font-semibold tracking-[-0.025em] md:mt-8 md:text-4xl">{title}</h1>
      <p className="mt-3 max-w-lg text-[0.9375rem] leading-relaxed text-muted-foreground">{children}</p>
    </>
  );
}

/** "Hello {name}" with the name emphasized; the template carries a `{name}` placeholder. */
function WithName({ template, name }: { template: string; name: string }) {
  const [before, after] = template.split("{name}");
  return (
    <>
      {before}
      <span className="font-medium text-foreground">@{name}</span>
      {after}
    </>
  );
}

function StepCount({ n }: { n: number }) {
  const locale = useLocale();
  return (
    <span className="font-mono text-xs text-muted-foreground tabular-nums">{tf("onboard.stepOf", { n, total: 2 }, locale)}</span>
  );
}

function FeaturesStep({ onContinue }: { onContinue: () => void }) {
  const { user } = useStore();
  const locale = useLocale();
  const isMobile = useIsMobile();

  const sections: Section[] = [
    {
      title: "onboard.liveTitle",
      body: "onboard.liveBody",
      example: <p className="text-sm text-foreground/80">{t("onboard.liveExample", locale)}</p>,
    },
    {
      title: "onboard.shareTitle",
      body: "onboard.shareBody",
      example: (
        <TaskRowMock>
          {t("onboard.shareExample", locale)}{" "}
          <span className="font-medium text-[var(--app-accent-foreground)]">{t("onboard.shareExampleUser", locale)}</span>
        </TaskRowMock>
      ),
    },
    {
      title: "onboard.planTitle",
      body: "onboard.planBody",
      example: (
        <div className="flex flex-wrap gap-2">
          {(["nav.today", "nav.upcoming", "nav.assigned"] as const).map((key) => (
            <span key={key} className="rounded-full border bg-[var(--app-surface)] px-3 py-1 text-xs font-medium">
              {t(key, locale)}
            </span>
          ))}
        </div>
      ),
    },
    ...(isMobile
      ? []
      : [
          {
            title: "onboard.fastTitle",
            body: "onboard.fastBody",
            example: (
              <dl className="grid max-w-sm grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-sm">
                <dt className="flex gap-1">
                  <Kbd>⌘</Kbd>
                  <Kbd>K</Kbd>
                </dt>
                <dd className="text-foreground/80">{t("onboard.fastTipK", locale)}</dd>
                <dt>
                  <Kbd>n</Kbd>
                </dt>
                <dd className="text-foreground/80">{t("onboard.fastTipN", locale)}</dd>
                <dt>
                  <Kbd>?</Kbd>
                </dt>
                <dd className="text-foreground/80">{t("onboard.fastTipHelp", locale)}</dd>
              </dl>
            ),
          } satisfies Section,
        ]),
    {
      title: "onboard.aiTitle",
      body: "onboard.aiBody",
      example: (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5 border-l-2 pl-3 text-sm text-foreground/80">
            <p>“{t("onboard.aiPrompt1", locale)}”</p>
            <p>“{t("onboard.aiPrompt2", locale)}”</p>
          </div>
          <p className="text-xs text-muted-foreground">{t("onboard.aiWhere", locale)}</p>
        </div>
      ),
    },
  ];

  return (
    <OnboardingShell
      heading={
        <Heading title={t("onboard.title", locale)}>
          <WithName template={t("onboard.signedInAs", locale)} name={user?.username ?? ""} />
        </Heading>
      }
      footer={
        <>
          <StepCount n={1} />
          <Button autoFocus onClick={onContinue} className="h-11 gap-2 rounded-xl px-6 text-[0.9375rem]">
            {t("onboard.continue", locale)}
            <ArrowRightIcon aria-hidden="true" className="size-4" />
          </Button>
        </>
      }
    >
      <ol className="divide-y border-y">
        {sections.map(({ title, body, example }, i) => (
          <li key={title} className="grid gap-x-6 gap-y-2 py-7 md:grid-cols-[2.5rem_1fr] md:py-8">
            <span aria-hidden="true" className="pt-0.5 font-mono text-xs text-muted-foreground tabular-nums">
              {String(i + 1).padStart(2, "0")}
            </span>
            <div>
              <h2 className="text-[1.0625rem] font-semibold tracking-tight">{t(title, locale)}</h2>
              <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-muted-foreground">{t(body, locale)}</p>
              <div className="mt-4">{example}</div>
            </div>
          </li>
        ))}
      </ol>
    </OnboardingShell>
  );
}

function ClaimStep() {
  const { user } = useStore();
  const locale = useLocale();
  const formId = useId();
  const [saving, setSaving] = useState(false);

  return (
    <OnboardingShell
      heading={
        <Heading title={t("onboard.claimTitle", locale)}>
          <WithName template={t("onboard.claimBody", locale)} name={user?.username ?? ""} />
        </Heading>
      }
      footer={
        <>
          <div className="hidden min-w-0 items-center gap-3 md:flex">
            <StepCount n={2} />
            <span className="text-xs text-muted-foreground">{t("onboard.claimLaterHint", locale)}</span>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <Button variant="ghost" onClick={finish} disabled={saving} className="h-11 rounded-xl px-4">
              {t("onboard.claimLater", locale)}
            </Button>
            <Button
              type="submit"
              form={formId}
              disabled={saving}
              focusableWhenDisabled
              className="h-11 gap-2 rounded-xl px-6 text-[0.9375rem]"
            >
              {t("onboard.claimSubmit", locale)}
              <ArrowRightIcon aria-hidden="true" className="size-4" />
            </Button>
          </div>
        </>
      }
    >
      <GuestUpgradeForm id={formId} hideSubmit onSavingChange={setSaving} onSaved={finish} className="max-w-sm" />
    </OnboardingShell>
  );
}
