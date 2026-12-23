import React from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";

interface Props {
  children: React.ReactNode;
  scope?: string;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || "Unexpected rendering error",
    };
  }

  componentDidCatch(error: Error) {
    console.error(`[KitMail ErrorBoundary${this.props.scope ? `:${this.props.scope}` : ""}]`, error);
  }

  handleReload = () => {
    this.setState({ hasError: false, message: "" });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="w-full h-full min-h-[200px] flex items-center justify-center p-6 bg-[var(--ol-bg)] text-[var(--ol-text)]">
          <div className="max-w-md w-full p-5 rounded-lg border border-[var(--ol-border)] bg-[var(--ol-card)] shadow-sm text-center space-y-3">
            <AlertTriangle className="w-7 h-7 text-amber-500 mx-auto" />
            <div className="text-[14px] font-semibold">
              {this.props.scope ? `Could not display ${this.props.scope}` : "Something went wrong"}
            </div>
            <div className="text-[12px] text-[var(--ol-muted)] break-words">
              {this.state.message}
            </div>
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#0f6cbd] hover:bg-[#115ea3] text-white text-[12.5px] font-semibold cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Reload view
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
