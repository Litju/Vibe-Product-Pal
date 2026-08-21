import { useEffect, useRef } from 'react';
import { javascript } from '@codemirror/lang-javascript';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { EditorState } from '@codemirror/state';
import { oneDarkTheme } from '@codemirror/theme-one-dark';
import { EditorView, keymap } from '@codemirror/view';
import { tags } from '@lezer/highlight';

/**
 * One Dark's palette, with its coral lifted from #e06c75 to #e87e86. The
 * original sits at 4.38:1 against the theme's own editor background, just under
 * WCAG AA; every other hue already clears it. The style is declared in full
 * rather than layered over `oneDark`, because CodeMirror resolves competing
 * highlight styles by sheet injection order, which is not ours to control.
 */
const chalky = '#e5c07b';
const coral = '#e87e86';
const cyan = '#56b6c2';
const invalid = '#ffffff';
const ivory = '#abb2bf';
const stone = '#7d8799';
const malibu = '#61afef';
const sage = '#98c379';
const whiskey = '#d19a66';
const violet = '#c678dd';

const vppOneDarkHighlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: violet },
  {
    tag: [tags.name, tags.deleted, tags.character, tags.propertyName, tags.macroName],
    color: coral,
  },
  { tag: [tags.function(tags.variableName), tags.labelName], color: malibu },
  { tag: [tags.color, tags.constant(tags.name), tags.standard(tags.name)], color: whiskey },
  { tag: [tags.definition(tags.name), tags.separator], color: ivory },
  {
    tag: [
      tags.typeName,
      tags.className,
      tags.number,
      tags.changed,
      tags.annotation,
      tags.modifier,
      tags.self,
      tags.namespace,
    ],
    color: chalky,
  },
  {
    tag: [
      tags.operator,
      tags.operatorKeyword,
      tags.url,
      tags.escape,
      tags.regexp,
      tags.link,
      tags.special(tags.string),
    ],
    color: cyan,
  },
  { tag: [tags.meta, tags.comment], color: stone },
  { tag: tags.strong, fontWeight: 'bold' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.link, color: stone, textDecoration: 'underline' },
  { tag: tags.heading, fontWeight: 'bold', color: coral },
  { tag: [tags.atom, tags.bool, tags.special(tags.variableName)], color: whiskey },
  { tag: [tags.processingInstruction, tags.string, tags.inserted], color: sage },
  { tag: tags.invalid, color: invalid },
]);

export const CodeMirrorSourceEditor = ({
  value,
  ariaLabel,
  onChange,
  onSave,
}: {
  readonly value: string;
  readonly ariaLabel: string;
  readonly onChange: (value: string) => void;
  readonly onSave: () => void;
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  onChangeRef.current = onChange;
  onSaveRef.current = onSave;

  useEffect(() => {
    if (hostRef.current === null) return;
    const view = new EditorView({
      state: EditorState.create({
        doc: value,
        extensions: [
          oneDarkTheme,
          syntaxHighlighting(vppOneDarkHighlightStyle),
          javascript({ jsx: true, typescript: true }),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({
            'aria-label': ariaLabel,
            spellcheck: 'false',
          }),
          keymap.of([
            {
              key: 'Mod-s',
              run: () => {
                onSaveRef.current();
                return true;
              },
            },
          ]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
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

  useEffect(() => {
    const view = viewRef.current;
    if (view === null || value === view.state.doc.toString()) return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
    });
  }, [value]);

  return (
    <div ref={hostRef} className="source-editor-codemirror" role="group" aria-label={ariaLabel} />
  );
};
