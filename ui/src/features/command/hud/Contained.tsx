import { Component, type ErrorInfo, type ReactNode } from "react";
import { cancelPendingChunkLoadReload, isChunkLoadError, onChunkLoadReloadAbandoned, reloadForChunkLoadError } from "@/lib/chunk-load-recovery";
import { captureBrowserException } from "@/lib/sentry";

export interface Failure {
  error: unknown;
  /** The app is about to reload to fetch the missing file. */
  reloading: boolean;
  retry: () => void;
}

interface ContainedProps {
  children: ReactNode;
  /** Shown in place of the failed part; nothing by default. */
  fallback?: (failure: Failure) => ReactNode;
}

interface ContainedState {
  failure: { error: unknown } | null;
  reloading: boolean;
}

/**
 * Keeps the failure of one part from taking the app with it. The command screen
 * is where the app opens, so without this a fault in it would lock people out.
 */
export class Contained extends Component<ContainedProps, ContainedState> {
  override state: ContainedState = { failure: null, reloading: false };
  private stopWaiting: (() => void) | null = null;

  static getDerivedStateFromError(error: unknown): Partial<ContainedState> {
    return { failure: { error } };
  }

  override componentDidCatch(error: unknown, { componentStack }: ErrorInfo) {
    const report = () => {
      console.error("A part of the command interface failed", error);
      captureBrowserException(error, { boundary: "overlay", componentStack });
    };
    // A file that is gone after an update: the app reloads, as it does for every page.
    if (!reloadForChunkLoadError(error)) return report();
    this.setState({ reloading: true });
    this.stopWaiting = onChunkLoadReloadAbandoned(() => {
      this.setState({ reloading: false });
      report();
    });
  }

  override componentWillUnmount() {
    this.stopWaiting?.();
    if (this.state.reloading) cancelPendingChunkLoadReload();
  }

  private readonly retry = () => {
    // React keeps a failed download for good; only a new page asks for it again.
    if (isChunkLoadError(this.state.failure?.error)) window.location.reload();
    else this.setState({ failure: null });
  };

  override render() {
    const { failure, reloading } = this.state;
    if (!failure) return this.props.children;
    return this.props.fallback?.({ error: failure.error, reloading, retry: this.retry }) ?? null;
  }
}
