'use client';

import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw, X } from 'lucide-react';

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
  onError?: (error: Error, errorInfo: ErrorInfo) => void;
  name?: string;
}

interface State {
  hasError: boolean;
  error: Error | null;
  errorInfo: ErrorInfo | null;
}

export class GraphErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false, error: null, errorInfo: null };
  }

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error, errorInfo: null };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    this.setState({ error, errorInfo });
    this.props.onError?.(error, errorInfo);
    
    // Log error for debugging
    console.error(`[GraphErrorBoundary${this.props.name ? ` - ${this.props.name}` : ''}]`, error, errorInfo);
  }

  handleRetry = (): void => {
    this.setState({ hasError: false, error: null, errorInfo: null });
  };

  render(): ReactNode {
    if (this.state.hasError) {
      // Custom fallback provided
      if (this.props.fallback) {
        return this.props.fallback;
      }

      // Default fallback UI
      return (
        <div
          className="flex flex-col items-center justify-center p-8 min-h-[200px] bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl"
          role="alert"
        >
          <div className="flex items-center gap-2 mb-4">
            <AlertTriangle className="w-8 h-8 text-red-500" aria-hidden="true" />
            <h3 className="text-lg font-semibold text-red-800 dark:text-red-200">
              Graph Component Error
            </h3>
          </div>
          
          <p className="text-center text-red-700 dark:text-red-300 mb-4 max-w-md">
            {this.state.error?.message || 'An unexpected error occurred in the graph visualization.'}
          </p>

          <details className="mb-4 w-full max-w-md">
            <summary className="cursor-pointer text-sm text-red-600 dark:text-red-400 hover:text-red-800 dark:hover:text-red-200">
              Show error details
            </summary>
            <pre className="mt-2 p-3 bg-red-100 dark:bg-red-900/30 rounded text-xs text-red-800 dark:text-red-200 overflow-auto max-h-40">
              {this.state.error?.stack || 'No stack trace available'}
            </pre>
          </details>

          <div className="flex items-center gap-2">
            <button
              onClick={this.handleRetry}
              className="flex items-center gap-2 px-4 py-2 bg-red-600 text-white rounded-lg hover:bg-red-700 transition-colors"
              aria-label="Retry loading graph"
            >
              <RefreshCw className="w-4 h-4" />
              Retry
            </button>
            <button
              onClick={() => window.location.reload()}
              className="flex items-center gap-2 px-4 py-2 bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
              aria-label="Reload page"
            >
              <X className="w-4 h-4" />
              Reload Page
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

// Specialized error boundary for React Flow nodes
interface NodeErrorBoundaryProps {
  children: ReactNode;
  nodeId?: string;
  onNodeError?: (nodeId: string, error: Error) => void;
}

export function NodeErrorBoundary({ children, nodeId, onNodeError }: NodeErrorBoundaryProps) {
  return (
    <GraphErrorBoundary
      name={`Node${nodeId ? ` - ${nodeId}` : ''}`}
      onError={(error) => onNodeError?.(nodeId ?? 'unknown', error)}
      fallback={
        <div className="flex items-center justify-center p-4 min-w-[120px] bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
          <span className="text-red-700 dark:text-red-300 text-sm font-mono">
            {nodeId ?? 'Node'} failed to render
          </span>
        </div>
      }
    >
      {children}
    </GraphErrorBoundary>
  );
}

// Specialized error boundary for React Flow edges
interface EdgeErrorBoundaryProps {
  children: ReactNode;
  edgeId?: string;
  onEdgeError?: (edgeId: string, error: Error) => void;
}

export function EdgeErrorBoundary({ children, edgeId, onEdgeError }: EdgeErrorBoundaryProps) {
  return (
    <GraphErrorBoundary
      name={`Edge${edgeId ? ` - ${edgeId}` : ''}`}
      onError={(error) => onEdgeError?.(edgeId ?? 'unknown', error)}
      fallback={
        <div className="flex items-center justify-center p-2 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded">
          <span className="text-red-700 dark:text-red-300 text-xs font-mono">
            {edgeId ?? 'Edge'} failed
          </span>
        </div>
      }
    >
      {children}
    </GraphErrorBoundary>
  );
}

// Specialized error boundary for the entire graph canvas
interface GraphCanvasErrorBoundaryProps {
  children: ReactNode;
  onCanvasError?: (error: Error) => void;
}

export function GraphCanvasErrorBoundary({ children, onCanvasError }: GraphCanvasErrorBoundaryProps) {
  return (
    <GraphErrorBoundary
      name="Graph Canvas"
      onError={onCanvasError}
      fallback={
        <div className="flex flex-col items-center justify-center h-full p-8 bg-gray-50 dark:bg-gray-900/50 border border-gray-200 dark:border-gray-800 rounded-xl">
          <AlertTriangle className="w-12 h-12 text-gray-400 dark:text-gray-600 mb-4" aria-hidden="true" />
          <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-2">
            Graph Visualization Unavailable
          </h3>
          <p className="text-center text-gray-600 dark:text-gray-400 mb-6 max-w-md">
            The knowledge graph could not be loaded. This may be due to a data error or browser compatibility issue.
          </p>
          <button
            onClick={() => window.location.reload()}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors"
          >
            Reload Page
          </button>
        </div>
      }
    >
      {children}
    </GraphErrorBoundary>
  );
}