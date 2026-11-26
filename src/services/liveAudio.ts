/**
 * Browser Speech-to-Text Dictation utility for English & Urdu.
 * Cleanly detects unsupported mobile browsers (such as iOS Safari standalone PWA)
 * and guides users to their native phone keyboard microphone without dead WebSocket sessions.
 */

export interface DictationHandle {
  stop: () => void;
}

export function isSpeechDictationSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as {
    SpeechRecognition?: new () => unknown;
    webkitSpeechRecognition?: new () => unknown;
  };
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export function startSpeechDictation(
  language: 'Auto-Detect' | 'English' | 'Urdu',
  onResult: (transcript: string, isFinal: boolean) => void,
  onError: (message: string) => void,
  onEnd: () => void
): DictationHandle | null {
  const SpeechRecognitionCtor =
    (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
      .SpeechRecognition ||
    (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;

  if (!SpeechRecognitionCtor) {
    onError(
      'Voice dictation is not supported in this mobile browser. Tap the microphone icon on your phone keyboard to dictate directly.'
    );
    return null;
  }

  const recognition = new SpeechRecognitionCtor() as {
    lang: string;
    interimResults: boolean;
    continuous: boolean;
    onresult: (ev: {
      results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
    }) => void;
    onerror: (ev: { error: string }) => void;
    onend: () => void;
    start: () => void;
    stop: () => void;
  };

  recognition.lang = language === 'Urdu' ? 'ur-PK' : 'en-US';
  recognition.interimResults = true;
  recognition.continuous = false;

  recognition.onresult = (event) => {
    let combined = '';
    let finalFlag = false;
    for (let i = 0; i < event.results.length; i++) {
      combined += event.results[i][0].transcript;
      if (event.results[i].isFinal) finalFlag = true;
    }
    onResult(combined.trim(), finalFlag);
  };

  recognition.onerror = (ev) => {
    if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
      onError('Microphone permission was blocked. Allow microphone access or use your phone keyboard mic.');
    } else if (ev.error === 'no-speech') {
      onError('No speech detected. Please try speaking again.');
    } else {
      onError(`Voice dictation unavailable (${ev.error}). You can type or use your phone keyboard mic.`);
    }
  };

  recognition.onend = () => {
    onEnd();
  };

  try {
    recognition.start();
  } catch {
    onError('Could not start voice dictation. Please tap your phone keyboard microphone instead.');
    return null;
  }

  return {
    stop: () => {
      try {
        recognition.stop();
      } catch {
        // ignore
      }
    },
  };
}
