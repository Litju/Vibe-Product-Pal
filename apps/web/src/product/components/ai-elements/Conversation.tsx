import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from 'react';

/*
 * AI Elements provenance: adapted from the official Conversation registry
 * component at https://elements.ai-sdk.dev/api/registry/conversation.json.
 * The registry version uses StickToBottom and Tailwind; VPP keeps the same
 * role=log/auto-follow contract and uses its existing CSS system instead.
 */
export type ConversationProps = ComponentPropsWithoutRef<'div'> & {
  readonly stickToBottom?: boolean;
  readonly children?: ReactNode;
};

export const Conversation = forwardRef<HTMLDivElement, ConversationProps>(
  ({ stickToBottom = true, children, ...props }, forwardedRef) => {
    const localRef = useRef<HTMLDivElement>(null);
    const latestHeight = useRef(0);
    useImperativeHandle(forwardedRef, () => localRef.current as HTMLDivElement);

    useEffect(() => {
      const node = localRef.current;
      if (node === null || !stickToBottom) return;
      const distance = node.scrollHeight - node.clientHeight - node.scrollTop;
      if (latestHeight.current === 0 || distance <= 48) node.scrollTop = node.scrollHeight;
      latestHeight.current = node.scrollHeight;
    }, [children, stickToBottom]);

    return (
      <div {...props} ref={localRef} role="log" aria-live="polite">
        {children}
      </div>
    );
  },
);
Conversation.displayName = 'AiElementsConversation';

export const ConversationContent = ({ className, ...props }: ComponentPropsWithoutRef<'div'>) => (
  <div className={className} {...props} />
);

export const ConversationEmptyState = ({
  className,
  ...props
}: ComponentPropsWithoutRef<'div'>) => <div className={className} {...props} />;
