import React from 'react';

/**
 * ErrorBoundary
 * Catches rendering or Canvas/HUD errors in child trees and displays a recovery UI.
 */
export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch(error, info) {
    console.error(`[ErrorBoundary${this.props.label ? ` - ${this.props.label}` : ''}]:`, error, info);
  }

  handleReset = () => {
    this.setState({ hasError: false });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          style={{
            padding: '24px',
            margin: '16px auto',
            maxWidth: '560px',
            borderRadius: '10px',
            backgroundColor: 'rgba(14, 15, 18, 0.96)',
            border: '1px solid #f59e0b',
            color: '#f8fafc',
            fontFamily: "'JetBrains Mono', monospace",
            textAlign: 'center'
          }}
        >
          <div style={{ color: '#fbbf24', fontWeight: 700, marginBottom: '8px' }}>
            {this.props.fallbackTitle || 'HUD MODULE FAULT DETECTED'}
          </div>
          <p style={{ fontSize: '0.82rem', color: '#cbd5e1', marginBottom: '14px' }}>
            {this.props.fallbackMessage || 'A visualization component encountered an unexpected runtime error.'}
          </p>
          <button
            type="button"
            onClick={this.handleReset}
            className="cyber-btn"
            style={{ fontSize: '0.78rem', padding: '8px 16px' }}
          >
            REINITIALIZE MODULE
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
