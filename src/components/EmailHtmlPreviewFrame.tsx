import React, { useCallback, useEffect, useRef, useState } from 'react';

export type EmailPreviewViewport = 'desktop' | 'tablet' | 'mobile';

const VIEWPORT_WIDTHS: Record<EmailPreviewViewport, number> = {
  desktop: 660,
  tablet: 520,
  mobile: 390,
};

interface EmailHtmlPreviewFrameProps {
  html: string;
  viewport: EmailPreviewViewport;
  fitOneScreen: boolean;
  maxOneScreenHeight?: number;
  testId?: string;
}

/**
 * Renders an email HTML document at its true canonical client width (Desktop 660px,
 * Tablet 520px, Mobile 390px) and auto-measures its exact height so:
 * - Zero internal scrollbars steal horizontal width
 * - Desktop preview never accidentally triggers mobile breakpoints
 * - Optional "Fit 1-Screen" mode scales the full email cleanly into a single viewport
 *   so the entire masthead-to-footer design is visible at once.
 *
 * Security: uses sandbox="allow-same-origin" strictly WITHOUT allow-scripts, allow-forms,
 * or allow-popups so JavaScript execution remains 100% disabled while allowing safe
 * parent measurement of document scrollHeight.
 */
export const EmailHtmlPreviewFrame: React.FC<EmailHtmlPreviewFrameProps> = ({
  html,
  viewport,
  fitOneScreen,
  maxOneScreenHeight = 590,
  testId = 'brevo-email-preview-iframe',
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [stageWidth, setStageWidth] = useState<number>(680);
  const [contentHeight, setContentHeight] = useState<number>(620);

  const canonicalWidth = VIEWPORT_WIDTHS[viewport];
  const isPhoneFrame = viewport === 'mobile';
  const isTabletFrame = viewport === 'tablet';
  const bezelAllowance = isPhoneFrame ? 16 : isTabletFrame ? 12 : 0;

  // Track available container width smoothly
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;

    const updateWidth = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0) {
        setStageWidth(Math.floor(rect.width));
      }
    };

    updateWidth();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateWidth);
      return () => window.removeEventListener('resize', updateWidth);
    }

    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const measureIframeHeight = useCallback(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    try {
      const doc = iframe.contentDocument;
      if (!doc || !doc.body) return;
      // Temporarily read the rendered content table height so auto-sizing shrinks cleanly too
      const firstTable = doc.body.querySelector('table');
      const tableH = firstTable ? Math.ceil(firstTable.getBoundingClientRect().height) : 0;
      const bodyH = Math.ceil(doc.body.scrollHeight || 0);
      const measured = Math.max(tableH, bodyH);
      if (measured >= 220 && measured <= 3200) {
        setContentHeight(measured);
      }
    } catch {
      // Fallback safely if browser restricts contentDocument access
    }
  }, []);

  // Re-measure shortly after HTML or viewport changes (covers image decode / layout settle)
  useEffect(() => {
    const t1 = window.setTimeout(measureIframeHeight, 60);
    const t2 = window.setTimeout(measureIframeHeight, 260);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [html, viewport, measureIframeHeight]);

  // Compute crisp proportional scale so left/right sides never squeeze or clip
  const availableWidth = Math.max(260, stageWidth - 24 - bezelAllowance);
  const widthScale = Math.min(1, availableWidth / canonicalWidth);
  const heightScale = fitOneScreen
    ? Math.min(1, Math.max(320, maxOneScreenHeight - bezelAllowance) / Math.max(260, contentHeight))
    : 1;
  const scale = Number(Math.max(0.45, Math.min(widthScale, heightScale)).toFixed(4));

  const scaledWidth = Math.ceil(canonicalWidth * scale);
  const scaledHeight = Math.ceil(contentHeight * scale);

  const outerBezelClass = isPhoneFrame
    ? 'rounded-[26px] border-[6px] border-slate-800 bg-[#F1F5F9] shadow-lg overflow-hidden'
    : isTabletFrame
    ? 'rounded-[18px] border-[4px] border-slate-700 bg-[#F1F5F9] shadow-md overflow-hidden'
    : 'rounded-xl border border-slate-200/80 bg-[#F1F5F9] shadow-xs overflow-hidden';

  return (
    <div
      ref={stageRef}
      className="w-full bg-slate-100/90 py-3.5 px-3 flex flex-col items-center justify-center overflow-hidden"
    >
      <div className={outerBezelClass}>
        <div
          className="relative overflow-hidden bg-[#F1F5F9]"
          style={{ width: `${scaledWidth}px`, height: `${scaledHeight}px` }}
        >
          <iframe
            ref={iframeRef}
            title="Live email HTML preview"
            data-testid={testId}
            sandbox="allow-same-origin"
            scrolling="no"
            srcDoc={html}
            onLoad={measureIframeHeight}
            className="block border-0 bg-[#F1F5F9] origin-top-left"
            style={{
              width: `${canonicalWidth}px`,
              height: `${contentHeight}px`,
              transform: scale < 0.999 ? `scale(${scale})` : 'none',
            }}
          />
        </div>
      </div>

      {scale < 0.99 && (
        <div className="mt-2 text-[10.5px] font-medium text-slate-500 tabular-nums">
          {fitOneScreen ? 'Full email fitted in one screen' : 'Scaled to panel width'} ·{' '}
          {Math.round(scale * 100)}% ({canonicalWidth}px {viewport} canvas)
        </div>
      )}
    </div>
  );
};
