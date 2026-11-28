import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  createConfirm,
} from "@ui-sdk/react/alert-dialog";
import { buttonVariants } from "./button";

type Question = { title: string; description: string; action: string; destructive?: boolean };

const ask = createConfirm<Question>();

/** `if (await confirm({...})) ...` from any event handler. Needs <ConfirmDialog /> mounted once. */
export const confirm = (question: Question): Promise<boolean> => ask(question);

export function ConfirmDialog() {
  return (
    <AlertDialog controller={ask.controller}>
      <AlertDialogBackdrop />
      <AlertDialogContent<Question>>
        {({ payload }) => (
          <>
            <div className="flex flex-col gap-2">
              <AlertDialogTitle className="text-lg font-semibold">{payload?.title}</AlertDialogTitle>
              <AlertDialogDescription className="text-muted-foreground">{payload?.description}</AlertDialogDescription>
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <AlertDialogClose className={buttonVariants({ variant: "outline" })}>Cancel</AlertDialogClose>
              <AlertDialogClose
                value="confirm"
                className={buttonVariants({ variant: payload?.destructive ? "destructive" : "default" })}
              >
                {payload?.action}
              </AlertDialogClose>
            </div>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}
