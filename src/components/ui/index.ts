/**
 * The core control set of the LibreCorsa UI standard (spec §4). Free of the car and track registries, so the home,
 * press and admin pages can use it as well as the game.
 */
export { Button, IconButton, type ButtonProps, type ButtonSize, type ButtonVariant, type IconButtonProps } from "./Button";
export {
  SettingRow,
  AdvancedPresenceProvider,
  SettingsDetailProvider,
  useReportAdvanced,
  useRowControl,
  useSettingRow,
  useSettingsDetail,
  type ControlA11yProps,
  type SettingRowContextValue,
  type SettingRowProps,
  type SettingsDetail,
} from "./SettingRow";
export { Toggle, type ToggleProps } from "./Toggle";
export { Slider, type SliderProps } from "./Slider";
export { Segmented, type SegmentedOption, type SegmentedProps } from "./Segmented";
export { Stepper, type StepperProps } from "./Stepper";
export { Select, type SelectOption, type SelectProps } from "./Select";
export { OptionTile, OptionTileGroup, type OptionTileGroupProps, type OptionTileProps } from "./OptionTile";
export { MediaTile, type MediaTileProps } from "./MediaTile";
export { TextField, type TextFieldProps } from "./TextField";
export { Tabs, adjacentTab, type TabItem, type TabsProps } from "./Tabs";
export { NavList, type NavListItem, type NavListProps } from "./NavList";
export { Card, CardTitle, Sheet, Well, type CardProps } from "./Surface";
export { Disclosure, type DisclosureProps } from "./Disclosure";
export { ConfirmDialog, type ConfirmDialogProps } from "./ConfirmDialog";
export { Modal, type ModalProps } from "./Modal";
export { Presence, usePresence, type PresenceProps, type PresenceState, type PresenceTiming } from "./Presence";
export { Overlay, type FieldEscape, type OverlayProps } from "./Overlay";
export { Popover, type PopoverProps, type PopoverCloseReason } from "./Popover";
export { Tooltip, type TooltipProps } from "./Tooltip";
export { InfoTip, type InfoTipProps } from "./InfoTip";
export { ScreenTransition, type ScreenTransitionProps, type TransitionDirection } from "./ScreenTransition";
export type { FloatingAlign, FloatingSide } from "./floating";
export { FOCUSABLE } from "./focusable";
export { motionMode, exitDelay, type MotionMode } from "./motion";
export { Toast, ToastRegion, useToasts, type ToastItem, type ToastProps, type ToastTone } from "./Toast";
export { LiveRegion, type LivePoliteness, type LiveRegionProps } from "./LiveRegion";
export { StatusBanner, type StatusBannerProps, type StatusBannerTone } from "./StatusBanner";
export { EmptyState, type EmptyStateProps } from "./EmptyState";
export { Skeleton, SkeletonText, type SkeletonProps } from "./Skeleton";
export { Meter, type MeterProps } from "./Meter";
export * from "./styles";

// ---- Kit polish: motion primitives and standings (docs/DESIGN.md §6, §10) ----
export { CountingNumber, RollingText, type CountingNumberProps, type RollingTextProps } from "./NumberMotion";
export {
  AchievementTile,
  LeaderboardRow,
  MedalBadge,
  PositionChange,
  Stagger,
  StreakTile,
  type AchievementTileProps,
  type LeaderboardRowProps,
  type MedalBadgeProps,
  type Podium,
  type PositionChangeProps,
  type StaggerProps,
  type StreakTileProps,
} from "./Standings";
export { useSlidingIndicator } from "./sliding-indicator";
export { useChangedSinceMount } from "./use-changed";
// ---- end of kit polish ----
// ---- Interface sound (docs/DESIGN.md §12) ----
export { UiSound, type UiSoundProps } from "./sound/UiSound";
export { useUiSound, useUiSoundSettings, uiSoundListening } from "./sound/useUiSound";
// ---- end of interface sound ----

// ---- Notifications and prompts (docs/DESIGN.md "Notifications and prompts") ----
export {
  notifications,
  notify,
  createNotificationStore,
  defaultDuration,
  onceSeen,
  markOnceSeen,
  clearOnceSeen,
  TONE_DURATION_MS,
  type DismissReason,
  type InputHintSpec,
  type NotificationAction,
  type NotificationClock,
  type NotificationInput,
  type NotificationItem,
  type NotificationPriority,
  type NotificationSlotName,
  type NotificationSnapshot,
  type NotificationStore,
  type NotificationTone,
  type SlotConfig,
} from "./notifications";
export {
  NotificationCentre,
  NotificationSlot,
  NotificationCard,
  useNotifications,
  type NotificationCardProps,
  type NotificationCentreProps,
  type NotificationOver,
  type NotificationSlotProps,
} from "./NotificationCentre";
export { PromptPill, InputHint, NOTIFICATION_ICON, NOTIFICATION_TONE, type InputHintProps, type PromptPillProps } from "./PromptPill";
export { HoldToConfirm, type HoldFeedback, type HoldToConfirmProps } from "./HoldToConfirm";
export { ProgressBar, ProgressRing, type ProgressBarProps, type ProgressRingProps } from "./Progress";
// ---- end of notifications ----
