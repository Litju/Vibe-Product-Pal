import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type ComponentPropsWithoutRef,
  type RefObject,
  type ReactNode,
} from 'react';
import { useAui, useAuiState } from '@assistant-ui/react';
import { flushTapSync } from '@assistant-ui/tap';

/*
 * prompt-kit provenance: adapted from the official prompt-input registry
 * source at https://prompt-kit.com/c/prompt-input.json. The VPP adaptation
 * replaces shadcn/Tailwind primitives with the existing shell CSS and binds
 * the source's value/focus/autosize behavior to assistant-ui's external store.
 */
type PromptInputContextValue = {
  readonly value: string;
  readonly setValue: (value: string) => void;
  readonly maxHeight: number | string;
  readonly onSubmit: () => void;
  readonly disabled: boolean;
  readonly textareaRef: RefObject<HTMLTextAreaElement | null>;
};

const PromptInputContext = createContext<PromptInputContextValue | null>(null);

const usePromptInput = (): PromptInputContextValue => {
  const value = useContext(PromptInputContext);
  if (value === null) throw new Error('PromptInputTextarea must be inside PromptInput.');
  return value;
};

export type PromptInputProps = ComponentPropsWithoutRef<'div'> & {
  readonly maxHeight?: number | string;
  readonly onSubmit?: () => void;
  readonly disabled?: boolean;
  readonly children: ReactNode;
};

export const PromptInput = ({
  maxHeight = 180,
  onSubmit,
  disabled = false,
  children,
  onClick,
  ...props
}: PromptInputProps) => {
  const aui = useAui();
  const value = useAuiState((state) => state.composer.text);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const context: PromptInputContextValue = {
    value,
    setValue: (next) => flushTapSync(() => aui.composer.setText(next)),
    maxHeight,
    onSubmit: onSubmit ?? (() => flushTapSync(() => aui.composer.send())),
    disabled,
    textareaRef,
  };

  return (
    <PromptInputContext.Provider value={context}>
      <div
        {...props}
        className={`prompt-kit-input ${disabled ? 'is-disabled' : ''} ${props.className ?? ''}`.trim()}
        onClick={(event) => {
          if (!disabled && event.target === event.currentTarget) textareaRef.current?.focus();
          onClick?.(event);
        }}
      >
        {children}
      </div>
    </PromptInputContext.Provider>
  );
};

export type PromptInputTextareaProps = ComponentPropsWithoutRef<'textarea'> & {
  readonly disableAutosize?: boolean;
};

export const PromptInputTextarea = ({
  disableAutosize = false,
  onChange,
  onKeyDown,
  ...props
}: PromptInputTextareaProps) => {
  const { value, setValue, maxHeight, onSubmit, disabled, textareaRef } = usePromptInput();
  const adjustHeight = (element: HTMLTextAreaElement | null) => {
    if (element === null || disableAutosize) return;
    element.style.height = 'auto';
    element.style.height =
      typeof maxHeight === 'number'
        ? `${Math.min(element.scrollHeight, maxHeight)}px`
        : `min(${element.scrollHeight}px, ${maxHeight})`;
  };

  useLayoutEffect(() => adjustHeight(textareaRef.current), [value, maxHeight, disableAutosize]);

  return (
    <textarea
      {...props}
      ref={(element) => {
        textareaRef.current = element;
        adjustHeight(element);
      }}
      value={value}
      disabled={disabled}
      rows={1}
      onChange={(event) => {
        adjustHeight(event.currentTarget);
        setValue(event.currentTarget.value);
        onChange?.(event);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault();
          onSubmit();
        }
        onKeyDown?.(event);
      }}
    />
  );
};

export const PromptInputActions = ({ className, ...props }: ComponentPropsWithoutRef<'div'>) => (
  <div className={`prompt-kit-actions ${className ?? ''}`.trim()} {...props} />
);
