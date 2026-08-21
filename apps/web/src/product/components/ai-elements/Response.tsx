import { Fragment, type ComponentPropsWithoutRef, type ReactNode } from 'react';

/*
 * AI Elements provenance: adapted from the official response/message response
 * component documented at https://elements.ai-sdk.dev/components/message and
 * the earlier response registry contract at
 * https://elements.ai-sdk.dev/api/registry/response.json. The upstream now
 * uses Streamdown and Tailwind; VPP keeps the safe markdown-rendering contract
 * without adding a second styling or chat runtime.
 */

const inlinePattern =
  /(\*\*([^*]+)\*\*|__([^_]+)__|`([^`]+)`|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|\*([^*\n]+)\*|_([^_\n]+)_)/gu;

const inline = (value: string, key: string): ReactNode[] => {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const match of value.matchAll(inlinePattern)) {
    const index = match.index ?? 0;
    if (index > cursor) nodes.push(value.slice(cursor, index));
    if (match[2] !== undefined || match[3] !== undefined)
      nodes.push(<strong key={`${key}-${index}`}>{match[2] ?? match[3]}</strong>);
    else if (match[4] !== undefined) nodes.push(<code key={`${key}-${index}`}>{match[4]}</code>);
    else if (match[5] !== undefined && match[6] !== undefined)
      nodes.push(
        <a key={`${key}-${index}`} href={match[6]} target="_blank" rel="noreferrer">
          {match[5]}
        </a>,
      );
    else nodes.push(<em key={`${key}-${index}`}>{match[7] ?? match[8]}</em>);
    cursor = index + match[0].length;
  }
  if (cursor < value.length) nodes.push(value.slice(cursor));
  return nodes;
};

const startsBlock = (line: string): boolean =>
  line.trim() === '' ||
  /^```/u.test(line) ||
  /^#{1,3}\s+/u.test(line) ||
  /^>\s?/u.test(line) ||
  /^\s*(?:[-*]|\d+\.)\s+/u.test(line);

const markdown = (value: string): ReactNode[] => {
  const lines = value.replace(/\r\n?/gu, '\n').split('\n');
  const blocks: ReactNode[] = [];
  for (let index = 0; index < lines.length; ) {
    const line = lines[index] ?? '';
    if (line.trim() === '') {
      index += 1;
      continue;
    }
    if (line.startsWith('```')) {
      const language = line.slice(3).trim();
      const code: string[] = [];
      index += 1;
      while (index < lines.length && !lines[index]?.startsWith('```')) {
        code.push(lines[index] ?? '');
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push(
        <pre key={`code-${index}`}>
          <code data-language={language || undefined}>{code.join('\n')}</code>
        </pre>,
      );
      continue;
    }
    const heading = /^(#{1,3})\s+(.+)$/u.exec(line);
    if (heading !== null) {
      const content = inline(heading[2] ?? '', `heading-${index}`);
      blocks.push(
        heading[1]?.length === 1 ? (
          <h3 key={`heading-${index}`}>{content}</h3>
        ) : (
          <h4 key={`heading-${index}`}>{content}</h4>
        ),
      );
      index += 1;
      continue;
    }
    if (/^>\s?/u.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^>\s?/u.test(lines[index] ?? '')) {
        quote.push((lines[index] ?? '').replace(/^>\s?/u, ''));
        index += 1;
      }
      blocks.push(
        <blockquote key={`quote-${index}`}>{inline(quote.join(' '), `quote-${index}`)}</blockquote>,
      );
      continue;
    }
    const list = /^\s*([-*]|\d+\.)\s+(.+)$/u.exec(line);
    if (list !== null) {
      const ordered = /\d+\./u.test(list[1] ?? '');
      const items: ReactNode[] = [];
      while (index < lines.length) {
        const item = /^\s*([-*]|\d+\.)\s+(.+)$/u.exec(lines[index] ?? '');
        if (item === null || /\d+\./u.test(item[1] ?? '') !== ordered) break;
        items.push(<li key={`item-${index}`}>{inline(item[2] ?? '', `item-${index}`)}</li>);
        index += 1;
      }
      blocks.push(
        ordered ? <ol key={`list-${index}`}>{items}</ol> : <ul key={`list-${index}`}>{items}</ul>,
      );
      continue;
    }
    const paragraph = [line.trim()];
    index += 1;
    while (index < lines.length && !startsBlock(lines[index] ?? '')) {
      paragraph.push((lines[index] ?? '').trim());
      index += 1;
    }
    blocks.push(
      <p key={`paragraph-${index}`}>{inline(paragraph.join(' '), `paragraph-${index}`)}</p>,
    );
  }
  return blocks;
};

export type ResponseProps = Omit<ComponentPropsWithoutRef<'div'>, 'children'> & {
  readonly children: string;
};

export const Response = ({ children, className, ...props }: ResponseProps) => (
  <div
    {...props}
    className={`ai-elements-response${className === undefined ? '' : ` ${className}`}`}
    data-ai-elements="response"
  >
    <Fragment>{markdown(children)}</Fragment>
  </div>
);
