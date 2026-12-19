/**
 * File drops on Linux.
 *
 * On Linux the webview is WebKitGTK. When a file is dragged in from the
 * desktop, WebKitGTK keeps it hidden from scripts: the drag events show only
 * "text/uri-list" (never "Files"), getData() is empty and dataTransfer.files
 * stays empty, even on drop. WebKitGTK hands the file over only as the native
 * default action of a drop on an <input type="file">.
 *
 * So on Linux the drop zone puts an invisible <input type="file"> over the
 * whole window while a drag is in progress, and lets it take the drop. Its
 * "change" event then carries the File objects, which go through the same
 * routing as a drop on Windows or macOS.
 *
 * A dragged link or image also shows "text/uri-list", but its URL is readable
 * on drop. WebKit loads that URL when such a drop is not cancelled, so the
 * catcher lets only drops with a hidden (empty) URI list through.
 */

/** Marks the invisible file input that catches drops on Linux. */
export const DROP_CATCHER_ATTR = "data-kk-drop-catcher"

/** True when a drag may carry files: "Files" everywhere, or a URI list on Linux. */
export function dragMayCarryFiles(types: readonly string[] | undefined, linux: boolean): boolean {
	if (!types) return false
	if (types.includes("Files")) return true
	return linux && types.includes("text/uri-list")
}

/** True when the event target is the Linux drop catcher, whose native drop must not be cancelled. */
export function isDropCatcher(target: EventTarget | null): boolean {
	return !!target && typeof (target as Element).hasAttribute === "function"
		&& (target as Element).hasAttribute(DROP_CATCHER_ATTR)
}

/**
 * True when a drop on the Linux catcher carries hidden files: WebKitGTK lists
 * "text/uri-list" but gives an empty value. Every other drop must be cancelled.
 */
export function dropHasHiddenFiles(dataTransfer: Pick<DataTransfer, "types" | "getData"> | null | undefined): boolean {
	if (!dataTransfer || !Array.from(dataTransfer.types ?? []).includes("text/uri-list")) return false
	return dataTransfer.getData("text/uri-list") === ""
}
