import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { HighlightedText } from '../panels/NlpPanel';

describe('NlpPanel highlighting', () => {
  it('highlights entities by the UTF-16 offsets the phone sends', () => {
    // "👍" is two UTF-16 units and the flag four, so "Paris" starts at 16
    // and "Rome" at 31 — the offsets the phone answers with.
    const text = '👍 Anna visited Paris 🇩🇰 and Rome';
    render(
      <HighlightedText
        text={text}
        result={{
          entities: [
            { text: 'Paris', type: 'place', start: 16, end: 21 },
            { text: 'Rome', type: 'place', start: 31, end: 35 },
          ],
        }}
      />,
    );
    const marks = screen.getAllByTitle('place').map((mark) => mark.textContent);
    expect(marks).toEqual(['Paris', 'Rome']);
  });
});
