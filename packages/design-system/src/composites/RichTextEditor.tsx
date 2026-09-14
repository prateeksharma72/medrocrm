import Mention from '@tiptap/extension-mention';
import { EditorContent, ReactRenderer, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import type { SuggestionKeyDownProps, SuggestionProps } from '@tiptap/suggestion';
import { Bold, Italic, List, ListOrdered } from 'lucide-react';
import { forwardRef, useEffect, useImperativeHandle, useState } from 'react';
import { IconButton } from '../primitives/Button.js';
import { Avatar } from '../primitives/Badge.js';
import { cn } from '../utils/cn.js';

/**
 * RichTextEditor with @mentions (TAD 4.3, FR-05.3).
 *
 * Emits HTML; the server sanitises it again (DOMPurify) and resolves mention
 * ids against real users, so what is typed here is a draft, not trusted input.
 * Mentions render as `<span data-type="mention" data-id="…">@Name</span>`.
 */
export interface MentionCandidate {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

export interface RichTextEditorProps {
  readonly value: string;
  readonly onChange: (html: string, meta: { mentionIds: string[]; isEmpty: boolean }) => void;
  /** Looks up users for @mentions. */
  readonly searchMentions?: (query: string) => Promise<readonly MentionCandidate[]>;
  readonly placeholder?: string;
  readonly minRows?: number;
  readonly onSubmit?: () => void;
  readonly className?: string;
  readonly 'aria-label'?: string;
  readonly id?: string;
}

function collectMentions(editor: Editor): string[] {
  const ids: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'mention' && typeof node.attrs.id === 'string') ids.push(node.attrs.id);
  });
  return [...new Set(ids)];
}

export function RichTextEditor({
  value,
  onChange,
  searchMentions,
  placeholder = 'Write a note… use @ to mention',
  minRows = 3,
  onSubmit,
  className,
  id,
  ...aria
}: RichTextEditorProps) {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: false, codeBlock: false, horizontalRule: false }),
      ...(searchMentions
        ? [
            Mention.configure({
              HTMLAttributes: { class: 'rounded-sm bg-brand-50 px-0.5 font-medium text-brand-700' },
              suggestion: {
                items: async ({ query }) => (await searchMentions(query)).slice(0, 8),
                render: () => {
                  let renderer: ReactRenderer<MentionListHandle, MentionListProps> | null = null;
                  return {
                    onStart: (props: SuggestionProps<MentionCandidate>) => {
                      renderer = new ReactRenderer(MentionList, { props, editor: props.editor });
                      document.body.appendChild(renderer.element as HTMLElement);
                      position(renderer.element as HTMLElement, props.clientRect?.());
                    },
                    onUpdate: (props: SuggestionProps<MentionCandidate>) => {
                      renderer?.updateProps(props);
                      if (renderer) position(renderer.element as HTMLElement, props.clientRect?.());
                    },
                    onKeyDown: (props: SuggestionKeyDownProps) => {
                      if (props.event.key === 'Escape') {
                        renderer?.destroy();
                        renderer?.element.remove();
                        renderer = null;
                        return true;
                      }
                      return renderer?.ref?.onKeyDown(props) ?? false;
                    },
                    onExit: () => {
                      renderer?.element.remove();
                      renderer?.destroy();
                      renderer = null;
                    },
                  };
                },
              },
            }),
          ]
        : []),
    ],
    content: value,
    editorProps: {
      attributes: {
        class: cn('prose-sm max-w-none px-3 py-2 text-base text-fg outline-none [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5'),
        style: `min-height: calc(${minRows} * 1.5em + var(--space-4))`,
        role: 'textbox',
        'aria-multiline': 'true',
        ...(aria['aria-label'] ? { 'aria-label': aria['aria-label'] } : {}),
        ...(id ? { id } : {}),
        'data-placeholder': placeholder,
      },
      handleKeyDown: (_view, event) => {
        if (onSubmit && (event.metaKey || event.ctrlKey) && event.key === 'Enter') {
          onSubmit();
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: current }) => onChange(current.getHTML(), { mentionIds: collectMentions(current), isEmpty: current.isEmpty }),
  });

  // External resets (e.g. after save) replace the content.
  useEffect(() => {
    if (editor && value !== editor.getHTML()) editor.commands.setContent(value, false);
  }, [editor, value]);

  return (
    <div className={cn('rounded-md border border-line bg-surface focus-within:border-line-focus', className)}>
      <div className="flex items-center gap-0.5 border-b border-line-subtle px-1 py-0.5">
        <IconButton icon={Bold} label="Bold" size="sm" shortcut="Ctrl B" onClick={() => editor?.chain().focus().toggleBold().run()} aria-pressed={editor?.isActive('bold')} />
        <IconButton icon={Italic} label="Italic" size="sm" shortcut="Ctrl I" onClick={() => editor?.chain().focus().toggleItalic().run()} aria-pressed={editor?.isActive('italic')} />
        <IconButton icon={List} label="Bulleted list" size="sm" onClick={() => editor?.chain().focus().toggleBulletList().run()} aria-pressed={editor?.isActive('bulletList')} />
        <IconButton icon={ListOrdered} label="Numbered list" size="sm" onClick={() => editor?.chain().focus().toggleOrderedList().run()} aria-pressed={editor?.isActive('orderedList')} />
      </div>
      <EditorContent editor={editor} className="[&_.is-editor-empty:first-child::before]:pointer-events-none [&_.is-editor-empty:first-child::before]:float-left [&_.is-editor-empty:first-child::before]:h-0 [&_.is-editor-empty:first-child::before]:text-fg-muted [&_.is-editor-empty:first-child::before]:content-[attr(data-placeholder)]" />
    </div>
  );
}

function position(element: HTMLElement, rect: DOMRect | null | undefined) {
  if (!rect) return;
  Object.assign(element.style, { position: 'fixed', left: `${rect.left}px`, top: `${rect.bottom + 4}px`, zIndex: 'var(--z-dropdown)' });
}

type MentionListProps = SuggestionProps<MentionCandidate>;
interface MentionListHandle {
  onKeyDown: (props: SuggestionKeyDownProps) => boolean;
}

const MentionList = forwardRef<MentionListHandle, MentionListProps>(function MentionList({ items, command }, ref) {
  const [index, setIndex] = useState(0);
  useEffect(() => setIndex(0), [items]);
  const select = (i: number) => {
    const item = items[i];
    if (item) command({ id: item.id, label: item.label });
  };
  useImperativeHandle(ref, () => ({
    onKeyDown: ({ event }) => {
      if (event.key === 'ArrowDown') {
        setIndex((i) => (i + 1) % Math.max(items.length, 1));
        return true;
      }
      if (event.key === 'ArrowUp') {
        setIndex((i) => (i - 1 + items.length) % Math.max(items.length, 1));
        return true;
      }
      if (event.key === 'Enter') {
        select(index);
        return true;
      }
      return false;
    },
  }));
  return (
    <div role="listbox" aria-label="Mention a user" className="min-w-56 rounded-lg border border-line bg-surface p-1 shadow-md">
      {items.length === 0 ? <div className="px-2 py-1.5 text-sm text-fg-muted">No users</div> : null}
      {items.map((item, i) => (
        <button
          key={item.id}
          type="button"
          role="option"
          aria-selected={i === index}
          onClick={() => select(i)}
          className={cn('flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-base', i === index && 'bg-hover')}
        >
          <Avatar name={item.label} size="xs" />
          <span className="truncate">{item.label}</span>
          {item.description ? <span className="truncate text-xs text-fg-muted">{item.description}</span> : null}
        </button>
      ))}
    </div>
  );
});
