"use client";

import { useEffect, useState } from "react";
import { CalendarClock } from "lucide-react";
import type { UseFormRegisterReturn } from "react-hook-form";
import { describeLocalTimeZone, isoToLocalInput } from "@/lib/datetime-local";

interface ScheduleFieldProps {
  /** The result of react-hook-form's `register("scheduledFor")`. */
  registration: UseFormRegisterReturn;
  error?: string;
}

/**
 * Date-and-time picker shown when a blog post's status is "Scheduled".
 *
 * The value is the editor's local wall-clock time ("2026-12-10T09:30"); the
 * page converts it to an absolute instant before sending it to the API
 * (see lib/datetime-local.ts), and the label below states which zone that is.
 * The zone and the earliest allowed time are read in an effect so the server
 * render and the first client render match.
 */
export function ScheduleField({ registration, error }: ScheduleFieldProps) {
  const [zone, setZone] = useState("");
  const [earliest, setEarliest] = useState("");

  useEffect(() => {
    setZone(describeLocalTimeZone());
    setEarliest(isoToLocalInput(new Date()));
  }, []);

  return (
    <div className="max-w-md">
      <label className="flex items-center gap-1.5 text-[11px] font-mono text-text-muted mb-1.5 tracking-wider">
        <CalendarClock className="w-3.5 h-3.5" />PUBLISH AT
      </label>
      <input
        type="datetime-local"
        min={earliest || undefined}
        className="input-cyber text-xs px-3 py-2 rounded-lg w-full"
        {...registration}
      />
      <p className="text-[10px] font-mono text-text-muted mt-1.5">
        The post stays hidden and goes live automatically at this time{zone ? ` — ${zone}` : ""}.
      </p>
      {error && <p className="text-[11px] font-mono text-neon-red mt-1">{error}</p>}
    </div>
  );
}
