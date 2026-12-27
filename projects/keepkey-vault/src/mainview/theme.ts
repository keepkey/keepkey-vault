import { createSystem, defaultConfig, defineConfig, defineRecipe } from "@chakra-ui/react";

/* The existing kk.* token names stay so we don't have to rewrite ~50 components
   in one motion. Their *values* are bridged to the v3 study palette so the app
   re-tints in place: graphite surfaces, cream text, muted gold + mint accents
   instead of pure black + #FFD700. Pure CSS variable consumption (via inline
   var(--ink-0) etc.) lives in src/mainview/styles/tokens.css; this file is the
   bridge for screens still rendered through Chakra. */

// Resolved in styles/tokens.css, where Settings → Appearance changes them.
const FONT_MONO  = "var(--font-mono)"
const FONT_SANS  = "var(--font-app)"
const FONT_SERIF = FONT_SANS


/* Button recipe tuned for the dark app shell.

   Chakra renders in light mode here, so the stock recipe drew light-gray
   outline borders and near-white hover fills on a near-black UI (the "white
   box" around "Scan Bitcoin QR"). These overrides keep the same variant and
   size NAMES, so the ~450 existing <Button> call sites pick them up without
   edits, while explicit style props at a call site still win.

   Sizes follow the app's compact mono type scale (11-14px) on a 4px grid:
     2xs 24px · xs 28px · sm 32px · md 36px · lg 44px
   Tinted gold/teal/rose and primary-gold actions live in
   components/ui/ActionButton.tsx. */
const buttonRecipe = defineRecipe({
	base: {
		fontFamily: FONT_SANS,
		fontWeight: "600",
		letterSpacing: "0.02em",
		borderRadius: "control",
		gap: "1.5",
		transitionProperty: "background, border-color, color, opacity, box-shadow",
		transitionDuration: "0.15s",
		_disabled: { opacity: 0.45, cursor: "not-allowed" },
	},
	variants: {
		size: {
			"2xs": { h: "6", minW: "6", px: "2", fontSize: "10px", textStyle: "none" },
			xs: { h: "7", minW: "7", px: "2.5", fontSize: "11px", textStyle: "none" },
			sm: { h: "8", minW: "8", px: "3.5", fontSize: "12px", textStyle: "none" },
			md: { h: "9", minW: "9", px: "4", fontSize: "13px", textStyle: "none" },
			lg: { h: "11", minW: "11", px: "6", fontSize: "14px", textStyle: "none" },
		},
		variant: {
			solid: {
				bg: "var(--ink-3)",
				color: "var(--text-0)",
				borderColor: "var(--line-2)",
				_hover: { bg: "var(--ink-4)" },
				_expanded: { bg: "var(--ink-4)" },
			},
			subtle: {
				bg: "rgba(var(--tint),0.04)",
				color: "var(--text-1)",
				borderColor: "transparent",
				_hover: { bg: "rgba(var(--tint),0.08)" },
				_expanded: { bg: "rgba(var(--tint),0.08)" },
			},
			surface: {
				bg: "rgba(var(--tint),0.04)",
				color: "var(--text-1)",
				borderColor: "var(--line)",
				shadow: "none",
				_hover: { bg: "rgba(var(--tint),0.08)" },
				_expanded: { bg: "rgba(var(--tint),0.08)" },
			},
			outline: {
				bg: "transparent",
				color: "var(--text-1)",
				borderColor: "var(--line-2)",
				_hover: { bg: "rgba(var(--tint),0.05)", borderColor: "rgba(var(--tint),0.18)" },
				_expanded: { bg: "rgba(var(--tint),0.05)" },
			},
			ghost: {
				bg: "transparent",
				color: "var(--text-1)",
				borderColor: "transparent",
				_hover: { bg: "rgba(var(--tint),0.06)" },
				_expanded: { bg: "rgba(var(--tint),0.06)" },
			},
			plain: {
				color: "var(--text-1)",
				_hover: { color: "var(--text-0)" },
			},
		},
	},
});

const config = defineConfig({
	globalCss: {
		"html, body": {
			fontFamily: FONT_SANS,
			letterSpacing: "-0.005em",
			fontFeatureSettings: '"ss01", "cv11"',
		},
		/* Chakra's own grey hides dark text in light mode. */
		"*::selection": { bg: "color-mix(in srgb, var(--gold) 38%, transparent)", color: "var(--text-0)" },
	},
	theme: {
		recipes: {
			button: buttonRecipe,
		},
		tokens: {
			/* Shared radii: controls (buttons, inputs, chips) vs. cards and panels. */
			radii: {
				control: { value: "10px" },
				card: { value: "16px" },
				panel: { value: "22px" },
			},
			fonts: {
				heading: { value: FONT_SANS },
				body:    { value: FONT_SANS },
				mono:    { value: FONT_MONO },
				serif:   { value: FONT_SERIF },
			},
			colors: {
				/* Gold ramp — desaturated study palette. The 500 slot stays the
				   "primary" gold and matches kk.gold. */
				gold: {
					50:  { value: "#FBF3D9" },
					100: { value: "#F8EBC0" },
					200: { value: "#F4DFA2" },
					300: { value: "#F0D484" },
					400: { value: "#ECCB76" },
					500: { value: "#E9C46A" }, // --gold
					600: { value: "#D9B25A" },
					700: { value: "#BF9A4A" },
					800: { value: "#A0813C" },
					900: { value: "#7A622D" },
				},
				kk: {
					/* Surfaces */
					bg:          { value: "var(--ink-0)" },
					cardBg:      { value: "var(--ink-1)" },
					cardBgHover: { value: "var(--ink-2)" },
					border:      { value: "var(--ink-3)" },
					borderAlt:   { value: "var(--ink-4)" },

					/* Brand */
					gold:      { value: "var(--gold)" },
					goldHover: { value: "var(--gold-2)" },
					/* Behind dark text (buttons, chosen options): stays bright in light mode. */
					goldFill:      { value: "var(--gold-fill)" },
					goldFillHover: { value: "var(--gold-fill-2)" },
					tealFill:      { value: "var(--teal-fill)" },

					/* Status accents — softened, no alarm-bell red */
					highlight: { value: "var(--rose)" },
					success:   { value: "var(--teal)" },
					warning:   { value: "var(--gold)" },
					error:     { value: "var(--rose)" },

					/* Text */
					textPrimary:   { value: "var(--text-0)" },
					textSecondary: { value: "var(--text-1)" },
					textMuted:     { value: "var(--text-2)" },
				},
			},
		},
		semanticTokens: {
			colors: {
				bg:                { value: "var(--ink-0)" },
				"bg.subtle":       { value: "var(--ink-1)" },
				"bg.muted":        { value: "var(--ink-2)" },
				fg:                { value: "var(--text-0)" },
				"fg.muted":        { value: "var(--text-1)" },
				border:            { value: "var(--ink-3)" },
				"border.emphasized": { value: "var(--ink-4)" },
			},
		},
	},
});

export const system = createSystem(defaultConfig, config);
