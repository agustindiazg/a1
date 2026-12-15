import { AuthScreen } from "@/components/AuthScreen";
import { LandingPage } from "@/components/LandingPage";
import { useSignedOutScreen } from "@/lib/signed-out-nav";

/** What a signed-out visitor sees: the landing page at "/", otherwise the sign-in or sign-up form. */
export function SignedOutScreen() {
  const screen = useSignedOutScreen();
  if (screen === "landing") return <LandingPage />;
  return <AuthScreen key={screen} initialMode={screen} />;
}
