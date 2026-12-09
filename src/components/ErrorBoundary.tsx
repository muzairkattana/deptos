import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { attemptSafeChunkReload, isDynamicImportChunkError } from '../utils/lazyWithRetry';

interface ErrorBoundaryProps {
  children: React.ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  isChunkError: boolean;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: '', isChunkError: false };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    const isChunk = isDynamicImportChunkError(error);
    if (isChunk) {
      return {
        hasError: true,
        isChunkError: true,
        message:
          'A newer version of this workspace was just deployed. Click Reload Workspace to load the latest update.',
      };
    }

    let readable = error?.message || 'An unexpected application error occurred.';
    if (readable.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(readable) as { error?: string; operationType?: string; path?: string };
        if (parsed.error) {
          readable = `Cloud database ${parsed.operationType || 'operation'} failed${
            parsed.path ? ` on ${parsed.path}` : ''
          }: ${parsed.error}`;
        }
      } catch {
        // Keep raw message
      }
    }
    return { hasError: true, message: readable, isChunkError: false };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error('UETMEvents ErrorBoundary caught:', error, info.componentStack);
    if (isDynamicImportChunkError(error)) {
      attemptSafeChunkReload();
    }
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen bg-[#F3F5F9] flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-[24px] bg-white border border-slate-200 shadow-lg p-6 space-y-4">
          <div className="w-11 h-11 rounded-2xl bg-red-50 border border-red-200 text-red-600 flex items-center justify-center">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div>
            <h1 className="font-display text-lg font-bold text-slate-900">
              {this.state.isChunkError ? 'Workspace update available' : 'Something went wrong'}
            </h1>
            <p className="text-xs text-slate-600 mt-1.5 leading-relaxed break-words">
              {this.state.message}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              this.setState({ hasError: false, message: '', isChunkError: false });
              window.location.reload();
            }}
            className="min-h-[42px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold inline-flex items-center gap-2 transition-colors"
          >
            <RefreshCw className="w-4 h-4" />
            Reload Workspace
          </button>
        </div>
      </div>
    );
  }
}
