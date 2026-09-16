/**
 * @medro/design-system — shared with MedroWorks (ADR-08, NFR-10).
 *
 * Tiers (TAD 4.1): tokens → primitives → composites → patterns → templates.
 * Tokens are authored in `tokens/*.json` (W3C format) and built with Style
 * Dictionary (`pnpm build:tokens`) into CSS custom properties, a Tailwind preset
 * and a typed export for charts. This package is the only place a colour or
 * spacing value is defined.
 *
 * Consumers: `import '@medro/design-system/styles.css'` once, add
 * `@medro/design-system/tailwind-preset` to their Tailwind config, and import
 * components from here.
 */
export { cn } from './utils/cn.js';
export { tokens, type Tokens } from './generated/tokens.js';

// Primitives
export { Button, IconButton, Link, buttonVariants, type ButtonProps, type IconButtonProps } from './primitives/Button.js';
export { Icon, Spinner, type IconProps } from './primitives/Icon.js';
export { Input, Textarea, Checkbox, Radio, RadioGroup, Switch, fieldBase, type InputProps } from './primitives/Input.js';
export { Select, Combobox, MultiSelect, type Option, type SelectProps, type ComboboxProps, type MultiSelectProps } from './primitives/Select.js';
export { Badge, StatusPill, Avatar, AvatarStack, type Tone, type BadgeProps, type AvatarProps } from './primitives/Badge.js';
export { Tooltip, TooltipProvider, Popover, PopoverTrigger, PopoverContent, PopoverAnchor, PopoverClose, type TooltipProps } from './primitives/Tooltip.js';
export { Kbd, Divider, Skeleton } from './primitives/Kbd.js';

// Composites
export {
  FormField,
  Card,
  CardHeader,
  CardBody,
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
  Dialog,
  DialogTrigger,
  DialogClose,
  DialogContent,
  Drawer,
  EmptyState,
  ErrorState,
  Stepper,
  PageHeader,
  Segmented,
  SegmentedControl,
  Breadcrumb,
  Pagination,
  type FormFieldProps,
  type DrawerProps,
  type Step,
} from './composites/Layout.js';
export { CanvasBackdrop } from './composites/CanvasBackdrop.js';
export { ToastProvider, useToast, Menu, type ToastOptions, type MenuItem } from './composites/Feedback.js';
export {
  DatePicker,
  DateRangePicker,
  CurrencyInput,
  PhoneInput,
  TagInput,
  FileDropzone,
  formatMoney,
  CURRENCIES,
  type Currency,
  type DateRangeValue,
} from './composites/Inputs.js';
export { DataTable, type DataTableProps, type DataTableColumnMeta, type ColumnDef, type RowSelectionState, type SortingState } from './composites/DataTable.js';
export {
  FilterBar,
  parseFilterDsl,
  serializeFilterDsl,
  FILTER_OPERATORS,
  OPERATOR_LABEL,
  type QuickFilter,
  type FilterClause,
  type FilterField,
  type FilterFieldType,
  type FilterOperator,
} from './composites/FilterBar.js';
export { CommandPalette, useCommandPaletteShortcut, type CommandItem, type CommandPaletteProps } from './composites/CommandPalette.js';
export { RichTextEditor, type MentionCandidate, type RichTextEditorProps } from './composites/RichTextEditor.js';
