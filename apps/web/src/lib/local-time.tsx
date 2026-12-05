"use client";
import { useEffect, useState } from "react";
import { COURSE_TIME_ZONE, courseTime, dateText, timeText } from "./course-time";

/** A time in the reader's own time zone. The server renders the course's zone; the browser swaps in its own after load. */
export function LocalTime({ at }: { at: string | number }) {
  const [text, setText] = useState(() => courseTime(at));
  useEffect(() => {
    setText(timeText(at));
  }, [at]);
  return <time dateTime={new Date(at).toISOString()}>{text}</time>;
}

/** A day in the reader's own time zone (the server's guess first, then the browser's own). */
export function LocalDate({ at }: { at: string | number }) {
  const [text, setText] = useState(() => dateText(at, COURSE_TIME_ZONE));
  useEffect(() => {
    setText(dateText(at));
  }, [at]);
  return <time dateTime={new Date(at).toISOString()}>{text}</time>;
}
