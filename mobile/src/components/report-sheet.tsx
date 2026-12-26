import { Alert } from "react-native";
import { REPORT_REASONS, sendReport, type ReportTarget } from "@/lib/safety";
import { ActionSheet } from "./action-sheet";

/** "Why are you reporting this?" Sends the report to the administrators. */
export function ReportSheet({ target, onClose }: { target: ReportTarget | null; onClose: () => void }) {
  return (
    <ActionSheet
      visible={!!target}
      title={target?.kind === "person" ? `Why are you reporting ${target.name}?` : "Why are you reporting this message?"}
      onClose={onClose}
      actions={REPORT_REASONS.map(({ reason, label }) => ({
        label,
        onPress: () => {
          if (!target) return;
          sendReport(target, reason).then(
            () => Alert.alert("Report sent", "An administrator will review it. The person isn't told who reported them."),
            (e: Error) => Alert.alert("Report not sent", e.message),
          );
        },
      }))}
    />
  );
}
