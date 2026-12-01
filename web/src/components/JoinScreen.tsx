import { useEffect, useState } from "react";
import { UsersIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "@/components/ui/toaster";
import { setPendingInvite } from "@/lib/router";
import { actions, useStore } from "@/lib/store";
import type { InvitePreview } from "../../../shared/types.ts";

export function JoinScreen({ token }: { token: string }) {
  const { projects } = useStore();
  const [preview, setPreview] = useState<InvitePreview | null>(null);
  const [error, setError] = useState("");
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    let active = true;
    setPreview(null);
    setError("");
    actions
      .previewInvite(token)
      .then((data) => active && setPreview(data))
      .catch((err: unknown) => active && setError(err instanceof Error ? err.message : "Invalid invite link"));
    return () => {
      active = false;
    };
  }, [token]);

  function goBack() {
    setPendingInvite(null);
    const first = projects.keys().next().value ?? null;
    if (first !== null) actions.selectProject(first);
    else actions.selectView("today");
  }

  async function join() {
    setJoining(true);
    try {
      const project = await actions.joinInvite(token);
      toast.success(`Joined "${project.name}"`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't join this project");
      setJoining(false);
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center p-4">
      <Card className="w-full max-w-sm">
        <CardHeader className="items-center text-center">
          <div className="mb-2 flex size-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <UsersIcon className="size-5" />
          </div>
          {error ? (
            <>
              <CardTitle className="text-xl">Invite unavailable</CardTitle>
              <CardDescription>{error}</CardDescription>
            </>
          ) : !preview ? (
            <>
              <CardTitle className="text-xl">Loading invite…</CardTitle>
              <CardDescription>Checking project details.</CardDescription>
            </>
          ) : (
            <>
              <CardTitle className="text-xl">Join “{preview.projectName}”</CardTitle>
              <CardDescription>
                Shared by @{preview.ownerUsername} · {preview.memberCount}{" "}
                {preview.memberCount === 1 ? "member" : "members"}
              </CardDescription>
            </>
          )}
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {preview && !error && (
            preview.alreadyMember && preview.projectId !== undefined ? (
              <Button className="w-full" onClick={() => actions.selectProject(preview.projectId!)}>
                Open project
              </Button>
            ) : (
              <Button className="w-full" disabled={joining} focusableWhenDisabled onClick={() => void join()}>
                {joining ? "Joining…" : "Join project"}
              </Button>
            )
          )}
          <Button variant="outline" className="w-full" onClick={goBack}>
            Back to my projects
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
