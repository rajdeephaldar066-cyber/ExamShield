"use client";

import React, { useEffect, useRef, useState } from "react";

interface LockdownWrapperProps {
  active: boolean;
  maxViolations?: number;
  onViolation: (reason: string, totalCount: number) => void;
  onMaxViolationsReached: () => void;
  children: React.ReactNode;
}

export default function LockdownWrapper({
  active,
  maxViolations = 3,
  onViolation,
  onMaxViolationsReached,
  children,
}: LockdownWrapperProps) {
  const [isFullscreen, setIsFullscreen] = useState<boolean>(true);
  const [warningBanner, setWarningBanner] = useState<string>("");
  const violationCountRef = useRef<number>(0);
  const lastViolationAtRef = useRef<number>(0);

  const registerViolation = (reason: string) => {
    const now = Date.now();
    // Debounce rapid duplicate events (e.g., blur + visibilitychange firing together)
    if (now - lastViolationAtRef.current < 1500) return;
    lastViolationAtRef.current = now;

    violationCountRef.current += 1;
    const count = violationCountRef.current;
    setWarningBanner(
      `Warning ${count}/${maxViolations}: ${reason}. Leaving the exam environment is logged.`
    );
    onViolation(reason, count);

    if (count >= maxViolations) {
      onMaxViolationsReached();
    }
  };

  const requestFullscreen = async () => {
    try {
      if (document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen();
      }
      setIsFullscreen(true);
    } catch {
      // Some mobile browsers (e.g. older iOS Safari) restrict programmatic fullscreen
      setIsFullscreen(true);
    }
  };

  useEffect(() => {
    if (!active) return;

    const handleVisibilityChange = () => {
      if (document.hidden || document.visibilityState !== "visible") {
        registerViolation("Tab switch or window minimized");
      }
    };

    const handleBlur = () => {
      registerViolation("Window lost focus");
    };

    const handleFullscreenChange = () => {
      const inFs = Boolean(document.fullscreenElement);
      setIsFullscreen(inFs);
      if (!inFs) {
        registerViolation("Exited fullscreen mode");
      }
    };

    const blockEvent = (e: Event) => {
      e.preventDefault();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const blockedCombo =
        e.key === "F12" ||
        (e.ctrlKey && e.shiftKey && ["i", "j", "c"].includes(key)) ||
        (e.ctrlKey && ["u", "p", "s", "c", "v", "x"].includes(key)) ||
        (e.metaKey && ["u", "p", "s", "c", "v", "x"].includes(key));

      if (blockedCombo) {
        e.preventDefault();
        e.stopPropagation();
        setWarningBanner("Blocked restricted keyboard shortcut.");
      }
    };

    setIsFullscreen(Boolean(document.fullscreenElement));

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("blur", handleBlur);
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    document.addEventListener("contextmenu", blockEvent);
    document.addEventListener("copy", blockEvent);
    document.addEventListener("cut", blockEvent);
    document.addEventListener("paste", blockEvent);
    document.addEventListener("selectstart", blockEvent);
    window.addEventListener("keydown", handleKeyDown, { capture: true });

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("blur", handleBlur);
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
      document.removeEventListener("contextmenu", blockEvent);
      document.removeEventListener("copy", blockEvent);
      document.removeEventListener("cut", blockEvent);
      document.removeEventListener("paste", blockEvent);
      document.removeEventListener("selectstart", blockEvent);
      window.removeEventListener("keydown", handleKeyDown, { capture: true });
    };
  }, [active]);

  if (!active) {
    return <>{children}</>;
  }

  return (
    <div className="no-select relative min-h-screen bg-slate-50">
      {warningBanner && (
        <div className="sticky top-0 z-40 bg-rose-600 px-4 py-2 text-center text-xs font-semibold text-white shadow-sm">
          {warningBanner}
        </div>
      )}

      {children}

      {!isFullscreen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/90 p-4 text-center">
          <div className="max-w-md rounded-2xl bg-white p-6 shadow-2xl">
            <h2 className="text-lg font-bold text-slate-900">
              Fullscreen Required
            </h2>
            <p className="mt-2 text-sm text-slate-600">
              You exited fullscreen mode. Return to fullscreen immediately to
              continue your exam.
            </p>
            <button
              onClick={requestFullscreen}
              className="mt-4 w-full rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700"
            >
              Return to Fullscreen
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
