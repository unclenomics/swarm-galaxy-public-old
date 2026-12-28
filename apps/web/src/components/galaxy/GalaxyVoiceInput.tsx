import type { VoiceInputPhase } from "@t3tools/client-runtime/voice-input";
import { mSource, msg, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import type { MessageResolver } from "~/i18n/messages";

export type GalaxyVoicePhase = VoiceInputPhase | "unavailable";
export type GalaxyVoiceBackend = "environment" | "browser" | "none";

export interface BrowserSpeechRecognitionAlternative {
  readonly transcript: string;
  readonly confidence?: number;
}

export interface BrowserSpeechRecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: BrowserSpeechRecognitionAlternative | undefined;
}

export interface BrowserSpeechRecognitionResultList {
  readonly length: number;
  readonly [index: number]: BrowserSpeechRecognitionResult | undefined;
}

export interface BrowserSpeechRecognitionEvent {
  readonly resultIndex: number;
  readonly results: BrowserSpeechRecognitionResultList;
}

export interface BrowserSpeechRecognitionErrorEvent {
  readonly error: string;
  readonly message?: string;
}

export interface BrowserSpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onstart: (() => void) | null;
  onresult: ((event: BrowserSpeechRecognitionEvent) => void) | null;
  onerror: ((event: BrowserSpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

export type BrowserSpeechRecognitionConstructor = new () => BrowserSpeechRecognitionInstance;

export interface BrowserSpeechRecognitionHost {
  readonly SpeechRecognition?: unknown;
  readonly webkitSpeechRecognition?: unknown;
}

/**
 * Safely detects the browser Web Speech API constructor (`SpeechRecognition` or
 * `webkitSpeechRecognition`). Safe in Node/SSR when `window` is undefined.
 */
export function detectBrowserSpeechRecognition(
  host?: BrowserSpeechRecognitionHost | null,
): BrowserSpeechRecognitionConstructor | null {
  const target: BrowserSpeechRecognitionHost | null =
    host !== undefined
      ? host
      : typeof window !== "undefined"
        ? (window as unknown as BrowserSpeechRecognitionHost)
        : null;
  if (!target) return null;
  if (typeof target.SpeechRecognition === "function") {
    return target.SpeechRecognition as BrowserSpeechRecognitionConstructor;
  }
  if (typeof target.webkitSpeechRecognition === "function") {
    return target.webkitSpeechRecognition as BrowserSpeechRecognitionConstructor;
  }
  return null;
}

/**
 * Appends a spoken transcript cleanly onto existing prompt text without losing typed text
 * or introducing duplicate spaces.
 */
export function appendTranscriptText(existing: string, transcript: string): string {
  const cleaned = transcript.trim();
  if (cleaned.length === 0) return existing;
  if (existing.trim().length === 0) return cleaned;
  if (/\s$/.test(existing)) return `${existing}${cleaned}`;
  return `${existing} ${cleaned}`;
}

/** Maps a browser SpeechRecognition error code to a concise, user-facing message. */
export function describeBrowserSpeechError(
  code: string,
  message?: string,
  resolve: MessageResolver = mSource,
): string {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return resolve(msg("Microphone permission denied"));
    case "audio-capture":
      return resolve(msg("No microphone found"));
    case "no-speech":
      return resolve(msg("No speech heard"));
    case "network":
      return resolve(msg("Speech recognition network error"));
    case "language-not-supported":
      return resolve(msg("Speech recognition language not supported"));
    case "aborted":
      return "";
    default:
      return message?.trim() || resolve(msg("Voice input failed"));
  }
}

/** Resolves an accessible label and tooltip for the Galaxy voice input button. */
export function resolveVoiceButtonLabel(
  phase: GalaxyVoicePhase,
  error?: string | null,
  resolve: MessageResolver = mSource,
): string {
  const trimmedError = error?.trim() ?? "";
  switch (phase) {
    case "idle":
      return resolve(msg("Start voice input"));
    case "preparing":
      return resolve(msg("Starting voice input..."));
    case "recording":
      return resolve(msg("Stop voice input"));
    case "transcribing":
      return resolve(msg("Transcribing..."));
    case "post-processing":
      return resolve(msg("Cleaning up transcript..."));
    case "unavailable":
      return trimmedError || resolve(msg("Voice input unavailable in this browser"));
    case "error":
      return trimmedError
        ? resolve(msg`Voice input error: ${{ error: trimmedError }}`)
        : resolve(msg("Voice input failed"));
  }
}

interface BrowserSpeechState {
  readonly phase: "idle" | "preparing" | "recording" | "error";
  readonly error: string | null;
  readonly isQuietNotice: boolean;
}

const INITIAL_BROWSER_SPEECH_STATE: BrowserSpeechState = {
  phase: "idle",
  error: null,
  isQuietNotice: false,
};

export function useBrowserSpeechFallback(input: {
  readonly ownerKey: string;
  readonly disabled: boolean;
  readonly onTranscript: (transcript: string) => void;
}) {
  const m = useMessages();
  const [state, setState] = useState<BrowserSpeechState>(INITIAL_BROWSER_SPEECH_STATE);
  const recognitionRef = useRef<BrowserSpeechRecognitionInstance | null>(null);
  const stoppingRef = useRef(false);
  const erroredRef = useRef(false);
  const previousOwnerRef = useRef(input.ownerKey);
  const onTranscriptRef = useRef(input.onTranscript);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest transcript handler accessible to browser SpeechRecognition callbacks
  useEffect(() => {
    onTranscriptRef.current = input.onTranscript;
  }, [input.onTranscript]);

  const supported = detectBrowserSpeechRecognition() !== null;

  const dismissError = () => {
    setState((current) => (current.phase === "error" ? INITIAL_BROWSER_SPEECH_STATE : current));
  };

  const stop = () => {
    const recognition = recognitionRef.current;
    if (!recognition) {
      setState(INITIAL_BROWSER_SPEECH_STATE);
      return;
    }
    stoppingRef.current = true;
    try {
      recognition.stop();
    } catch {
      recognitionRef.current = null;
      setState(INITIAL_BROWSER_SPEECH_STATE);
    }
  };

  const abort = useStableCallback(() => {
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (!recognition) return;
    stoppingRef.current = true;
    try {
      recognition.abort();
    } catch {
      // Ignore browser abort errors during teardown.
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts any active browser dictation session when switching threads
  useEffect(() => {
    if (previousOwnerRef.current === input.ownerKey) return;
    previousOwnerRef.current = input.ownerKey;
    abort();
  }, [input.ownerKey, abort]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts any active browser dictation session on unmount
  useEffect(() => () => abort(), [abort]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-dismisses quiet "no speech" notice after a short delay
  useEffect(() => {
    if (state.phase !== "error" || !state.isQuietNotice) return;
    const timer = window.setTimeout(() => {
      setState((current) =>
        current.phase === "error" && current.isQuietNotice ? INITIAL_BROWSER_SPEECH_STATE : current,
      );
    }, 2_500);
    return () => window.clearTimeout(timer);
  }, [state.phase, state.isQuietNotice]);

  const start = () => {
    if (input.disabled) return;
    const RecognitionCtor = detectBrowserSpeechRecognition();
    if (!RecognitionCtor) {
      setState({
        phase: "error",
        error: m(msg("Voice input unavailable in this browser")),
        isQuietNotice: false,
      });
      return;
    }

    abort();
    stoppingRef.current = false;
    erroredRef.current = false;

    try {
      const recognition = new RecognitionCtor();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang =
        typeof navigator !== "undefined" && navigator.language ? navigator.language : "en-US";

      recognition.onstart = () => {
        if (recognitionRef.current !== recognition) return;
        setState({ phase: "recording", error: null, isQuietNotice: false });
      };

      recognition.onresult = (event) => {
        if (recognitionRef.current !== recognition) return;
        const finals: Array<string> = [];
        for (let index = event.resultIndex; index < event.results.length; index += 1) {
          const result = event.results[index];
          if (!result?.isFinal) continue;
          const piece = result[0]?.transcript;
          if (piece && piece.trim().length > 0) {
            finals.push(piece);
          }
        }
        if (finals.length > 0) {
          onTranscriptRef.current(finals.join(" "));
        }
      };

      recognition.onerror = (event) => {
        if (recognitionRef.current !== recognition) return;
        if (event.error === "aborted" && stoppingRef.current) return;
        const message = describeBrowserSpeechError(event.error, event.message, m);
        if (!message) return;
        erroredRef.current = true;
        setState({
          phase: "error",
          error: message,
          isQuietNotice: event.error === "no-speech",
        });
      };

      recognition.onend = () => {
        if (recognitionRef.current !== recognition) return;
        recognitionRef.current = null;
        stoppingRef.current = false;
        if (!erroredRef.current) {
          setState(INITIAL_BROWSER_SPEECH_STATE);
        }
      };

      recognitionRef.current = recognition;
      setState({ phase: "preparing", error: null, isQuietNotice: false });
      recognition.start();
    } catch (error) {
      recognitionRef.current = null;
      setState({
        phase: "error",
        error:
          error instanceof Error && error.message
            ? error.message
            : m(msg("Could not start voice input")),
        isQuietNotice: false,
      });
    }
  };

  return {
    supported,
    state,
    start,
    stop,
    dismissError,
    abort: () => {
      abort();
      setState(INITIAL_BROWSER_SPEECH_STATE);
    },
  };
}
