import { AuthScreen } from "@/components/AuthScreen";
import { LandingPage } from "@/components/LandingPage";
import { PasswordResetScreen } from "@/components/PasswordResetScreen";
import { useSignedOutScreen } from "@/lib/signed-out-nav";

/** What a signed-out visitor sees: the landing page at "/", otherwise the sign-in or sign-up form. */
export function SignedOutScreen() {
  const screen = useSignedOutScreen();
  if (screen === "landing") return <LandingPage />;
  if (screen === "forgot" || screen === "reset") return <PasswordResetScreen key={screen} step={screen} />;
  return <AuthScreen key={screen} initialMode={screen} />;
}
