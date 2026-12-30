import { Component, lazy, type ComponentType } from "react";

/** Share successful imports, but let each failed disclosure retry independently. */
export function optionalLazy<P extends object>(load: () => Promise<{ default: ComponentType<P> }>) {
  let current = lazy(load);
  return class OptionalSection extends Component<P, { failed: boolean; section: typeof current }> {
    state = { failed: false, section: current };
    static getDerivedStateFromError() { return { failed: true }; }
    componentDidCatch() {
      if (current === this.state.section) current = lazy(load);
      if ("onFail" in this.props && typeof this.props.onFail === "function") this.props.onFail();
    }
    render() {
      if (this.state.failed) return <p role="alert" className="hb-caption" style={{ pointerEvents: "auto" }}>This section could not load.{" "}
        <button type="button" className="hb-textbtn" onClick={() => this.setState({ failed: false, section: current })}>Retry details</button>
      </p>;
      const Section = this.state.section as ComponentType<P>;
      return <Section {...this.props} />;
    }
  };
}
