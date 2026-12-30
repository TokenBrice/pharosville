import { reportClientError } from "../error-reporter";
import { Component, type ErrorInfo, type ReactNode } from "react";

interface SectionErrorBoundaryProps {
  children: ReactNode;
  name: string;
  supportingText?: string;
  fallback?: (retry: () => void, attempts: number) => ReactNode;
  onRetry?: () => void;
}

interface SectionErrorBoundaryState {
  error: Error | null;
  attempts: number;
}

export class SectionErrorBoundary extends Component<SectionErrorBoundaryProps, SectionErrorBoundaryState> {
  state: SectionErrorBoundaryState = { error: null, attempts: 0 };

  static getDerivedStateFromError(error: Error): Pick<SectionErrorBoundaryState, "error"> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    reportClientError("render", { kind: "component-failure", section: this.props.name, message: error.message }, `${this.props.name}:${error.message}`);
    console.error(`[${this.props.name}] render failed`, error, info);
  }

  render() {
    if (!this.state.error) return this.props.children;
    if (this.props.fallback) return this.props.fallback(() => {
      this.props.onRetry?.();
      this.setState((state) => ({ error: null, attempts: state.attempts + 1 }));
    }, this.state.attempts);

    return (
      <section className="pharosville-narrow" aria-labelledby="pharosville-error-title">
        <div className="pharosville-narrow__inner">
          <div className="pharosville-narrow__beacon" aria-hidden="true" />
          <p className="pharosville-narrow__kicker">{this.props.name}</p>
          <h2 id="pharosville-error-title">The harbour did not render.</h2>
          <p>{this.props.supportingText}</p>
          <button type="button" onClick={() => window.location.reload()}>Reload harbour</button>
        </div>
      </section>
    );
  }
}
