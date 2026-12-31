import React from 'react';

interface State {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="min-h-screen flex items-center justify-center p-6 bg-zinc-950 text-zinc-100">
          <div className="max-w-md w-full rounded-2xl border border-rose-500/30 bg-zinc-900 p-6 space-y-3">
            <h1 className="text-base font-bold text-rose-400">Đã xảy ra lỗi giao diện</h1>
            <pre className="text-xs font-mono text-zinc-300 whitespace-pre-wrap break-words bg-black/50 p-3 rounded-xl">
              {this.state.error.message}
            </pre>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="h-9 px-4 rounded-xl bg-indigo-600 text-white text-xs font-bold cursor-pointer"
            >
              Tải lại trang
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
