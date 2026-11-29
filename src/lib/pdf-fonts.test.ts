import { describe, expect, it } from 'vitest';
import { PDF_FONT, pdfText } from './pdf-fonts';

describe('pdfText', () => {
  it('behält Sonderbuchstaben mit eingebetteter Schrift, entfernt Emojis', () => {
    expect(pdfText('📍 Ayşe Yılmaz – Ionuț ', PDF_FONT)).toBe('Ayşe Yılmaz – Ionuț');
    expect(pdfText('Zeile 1\nZeile\u0007 2')).toBe('Zeile 1\nZeile 2');
  });
  it('schreibt ohne eingebettete Schrift lesbar um', () => {
    expect(pdfText('Ayşe Yılmaz, Łukasz Wójcik, Müller', 'helvetica')).toBe('Ayse Yilmaz, Lukasz Wójcik, Müller');
  });
});
