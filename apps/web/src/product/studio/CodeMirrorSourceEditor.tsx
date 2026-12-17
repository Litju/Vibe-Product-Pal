import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { javascript } from '@codemirror/lang-javascript';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Annotation, Compartment, EditorState } from '@codemirror/state';
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';

/**
 * One Dark's palette, with its coral lifted from #e06c75 to #e87e86. The
 * original sits at 4.38:1 against the theme's own editor background, just under
 * WCAG AA; every other hue already clears it. The style is declared in full
 * rather than layered over `oneDark`, because CodeMirror resolves competing
 * highlight styles by sheet injection order, which is not ours to control.
 */
/*
 * Atelier ink: meaning through weight and lightness, never hue. Keywords
 * carry weight, types carry light, strings and comments recede.
 */
const INK = '#eee8de';
const INK2 = '#bfb7ab';
const INK3 = '#9d958a';
const INK4 = '#5f5a53';
const VELLUM = '#f6f1e7';

const atelierHighlightStyle = HighlightStyle.define([
  {
    tag: [
      tags.keyword,
      tags.controlKeyword,
      tags.moduleKeyword,
      tags.operatorKeyword,
      tags.definitionKeyword,
      tags.modifier,
    ],
    color: INK2,
    fontWeight: '600',
  },
  {
    tag: [tags.typeName, tags.className, tags.namespace, tags.tagName],
    color: VELLUM,
    fontWeight: '600',
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.regexp, tags.escape, tags.inserted],
    color: INK2,
  },
  { tag: [tags.number, tags.bool, tags.atom, tags.null, tags.constant(tags.name)], color: INK2 },
  { tag: [tags.comment, tags.lineComment, tags.blockComment, tags.meta], color: INK3 },
  {
    tag: [tags.punctuation, tags.separator, tags.bracket, tags.operator, tags.angleBracket],
    color: INK3,
  },
  {
    tag: [
      tags.variableName,
      tags.propertyName,
      tags.attributeName,
      tags.labelName,
      tags.function(tags.variableName),
    ],
    color: INK,
  },
  { tag: tags.definition(tags.variableName), color: INK },
  { tag: tags.strong, fontWeight: 'bold' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.link, color: INK2, textDecoration: 'underline' },
  { tag: tags.heading, fontWeight: 'bold', color: INK },
  { tag: tags.invalid, color: INK, textDecoration: 'underline wavy' },
]);

const atelierTheme = EditorView.theme(
  {
    '&': {
      height: '100%',
      backgroundColor: '#050504',
      color: INK,
      fontSize: '12.5px',
    },
    '.cm-scroller': {
      fontFamily: 'var(--font-mono-stack)',
      lineHeight: '21px',
      fontVariantLigatures: 'none',
    },
    '.cm-content': { padding: '12px 0 24px', caretColor: VELLUM },
    '.cm-line': { padding: '0 16px 0 14px' },
    '.cm-gutters': {
      minWidth: '44px',
      border: 'none',
      backgroundColor: '#050504',
      color: INK4,
    },
    '.cm-lineNumbers .cm-gutterElement': {
      minWidth: '34px',
      padding: '0 0 0 6px',
      fontSize: '11.5px',
      textAlign: 'right',
    },
    '.cm-activeLine': { backgroundColor: '#161514', boxShadow: 'inset 2px 0 0 #9d958a' },
    '.cm-activeLineGutter': { backgroundColor: '#161514', color: INK2 },
    '.cm-cursor, .cm-dropCursor': { borderLeftColor: VELLUM, borderLeftWidth: '1.5px' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
      backgroundColor: 'rgba(246, 241, 231, 0.18)',
    },
    '&.cm-focused': { outline: 'none' },
    '.cm-matchingBracket': { backgroundColor: 'rgba(246, 241, 231, 0.12)', color: INK },
  },
  { dark: true },
);

const replaceFromSnapshot = Annotation.define<boolean>();

export const CodeMirrorSourceEditor = ({
  value,
  ariaLabel,
  readOnly,
  onChange,
  onSave,
}: {
  readonly value: string;
  readonly ariaLabel: string;
  readonly readOnly: boolean;
  readonly onChange: (value: string) => void;
  readonly onSave: (value: string) => void;
}) => {
  const [editability] = useState(() => new Compartment());
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;

  useLayoutEffect(() => {
    if (hostRef.current === null) return;
    const view = new EditorView({
      state: EditorState.create({
        doc: value,
        extensions: [
          atelierTheme,
          editability.of([]),
          lineNumbers(),
          highlightActiveLineGutter(),
          highlightActiveLine(),
          syntaxHighlighting(atelierHighlightStyle),
          javascript({ jsx: true, typescript: true }),
          EditorView.contentAttributes.of({
            'aria-label': ariaLabel,
            spellcheck: 'false',
          }),
          keymap.of([
            {
              key: 'Mod-s',
              run: (view) => {
                // What is in the editor at the keystroke, not what React has
                // caught up with: a save pressed mid-typing keeps every key.
                onSaveRef.current(view.state.doc.toString());
                return true;
              },
            },
          ]),
          EditorView.updateListener.of((update) => {
            if (
              update.docChanged &&
              !update.transactions.some((transaction) =>
                transaction.annotation(replaceFromSnapshot),
              )
            )
              onChangeRef.current(update.state.doc.toString());
          }),
        ],
      }),
      parent: hostRef.current,
    });
    // CodeMirror's own scroller is the scrollable region, so that is the node
    // that must be keyboard reachable. Putting the tab stop on our wrapper
    // instead left the scroller unreachable and failed axe.
    view.scrollDOM.setAttribute('tabindex', '0');
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // The active file is the component key; changing it remounts the editor, so
    // the view is built once per file and later edits flow through the effect
    // below. (No eslint-disable here: this config has no react-hooks plugin, so
    // naming that rule was itself a lint error.)
  }, []);

  useLayoutEffect(() => {
    viewRef.current?.dispatch({
      effects: editability.reconfigure([
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        EditorView.contentAttributes.of({ 'aria-readonly': String(readOnly) }),
      ]),
    });
  }, [editability, readOnly]);

  useEffect(() => {
    const view = viewRef.current;
    if (view === null || value === view.state.doc.toString()) return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
      annotations: replaceFromSnapshot.of(true),
    });
  }, [value]);

  return (
    <div ref={hostRef} className="source-editor-codemirror" role="group" aria-label={ariaLabel} />
  );
};
