import { useEffect, useId, useRef, useState } from "react"
import { Box, Text, useBoxMetrics, useFocus, useFocusManager, useInput } from "ink"
import { boxOf, isInside, useMouse } from "../mouse.js"
import { theme } from "../theme.js"

const WHEEL_STEP = 3

// A box of fixed size whose content scrolls vertically.
// Keyboard, with focus (Tab): ↑ ↓, PgUp PgDn, Home and End.
// Mouse: the wheel over the box, and a click or a drag on the scrollbar.
// With `stickToBottom`, it follows the end of the content while the user has not scrolled up.
export function ScrollView({ title, stickToBottom = false, children, ...boxProps }) {
    const id = useId()
    const { isFocused } = useFocus({ id })
    const { focus } = useFocusManager()
    const frameRef = useRef(null)
    const viewportRef = useRef(null)
    const contentRef = useRef(null)
    const scrollbarRef = useRef(null)
    const draggingRef = useRef(false)
    const viewport = useBoxMetrics(viewportRef)
    const content = useBoxMetrics(contentRef)

    const maxOffset = Math.max(0, content.height - viewport.height)
    const [offset, setOffset] = useState(0)
    const [following, setFollowing] = useState(stickToBottom)
    const y = following ? maxOffset : Math.min(offset, maxOffset)

    useEffect(() => {
        if (following) setOffset(maxOffset)
    }, [following, maxOffset])

    const scrollTo = (next) => {
        const clamped = Math.max(0, Math.min(maxOffset, Math.round(next)))
        setOffset(clamped)
        setFollowing(stickToBottom && clamped === maxOffset)
    }

    // Moves the content so that the thumb is under the pointer.
    const scrollToPointer = (pointerY) => {
        const bar = boxOf(scrollbarRef)
        if (!bar || bar.height < 2) return
        const ratio = Math.max(0, Math.min(1, (pointerY - bar.y) / (bar.height - 1)))
        scrollTo(ratio * maxOffset)
    }

    useInput(
        (_input, key) => {
            const page = Math.max(1, viewport.height - 1)
            if (key.upArrow) scrollTo(y - 1)
            else if (key.downArrow) scrollTo(y + 1)
            else if (key.pageUp) scrollTo(y - page)
            else if (key.pageDown) scrollTo(y + page)
            else if (key.home) scrollTo(0)
            else if (key.end) scrollTo(maxOffset)
        },
        { isActive: isFocused },
    )

    useMouse((event) => {
        if (event.type === "up") {
            draggingRef.current = false
            return
        }
        if (event.type === "drag" && draggingRef.current) {
            scrollToPointer(event.y)
            return
        }
        if (!isInside(frameRef, event)) return

        if (event.type === "wheelUp") scrollTo(y - WHEEL_STEP)
        else if (event.type === "wheelDown") scrollTo(y + WHEEL_STEP)
        else if (event.type === "down" && event.button === "left") {
            focus(id)
            if (maxOffset > 0 && isInside(scrollbarRef, event)) {
                draggingRef.current = true
                scrollToPointer(event.y)
            }
        }
    })

    return (
        <Box
            ref={frameRef}
            flexDirection="column"
            // Square corners: ╭╮╰╯ are missing from fonts like Monaco (the default of the Pro profile of
            // Terminal.app), which then draws them from another font and the lines come out crooked.
            borderStyle="single"
            borderColor={isFocused ? theme.brand.ring : theme.border.default}
            borderBackgroundColor={theme.bg.page}
            backgroundColor={theme.bg.inset}
            overflow="hidden"
            {...boxProps}
        >
            <Box justifyContent="space-between" paddingX={1}>
                <Text color={isFocused ? theme.brand.text : theme.text.tertiary} bold>
                    {title.toUpperCase()}
                </Text>
                <Text color={theme.text.tertiary}>
                    {content.height ? `${y + 1}-${Math.min(content.height, y + viewport.height)}/${content.height}` : ""}
                </Text>
            </Box>
            <Box flexDirection="row" flexGrow={1} flexBasis={0} overflow="hidden">
                <Box
                    ref={viewportRef}
                    flexGrow={1}
                    flexDirection="column"
                    overflow="hidden"
                    contentOffsetY={y}
                    paddingX={1}
                >
                    <Box ref={contentRef} flexDirection="column" flexShrink={0}>
                        {children}
                    </Box>
                </Box>
                <Box ref={scrollbarRef} width={1} flexDirection="column">
                    <Scrollbar height={viewport.height} offset={y} total={content.height} active={isFocused} />
                </Box>
            </Box>
        </Box>
    )
}

function Scrollbar({ height, offset, total, active }) {
    if (!height || total <= height) return null

    const thumbSize = Math.max(1, Math.round((height * height) / total))
    const thumbStart = Math.round((offset / (total - height)) * (height - thumbSize))
    // The thumb is a cell painted with its background, not a glyph: heavy lines such as ┃ are
    // missing from fonts like Monaco, and the terminal then takes them from another font that
    // does not line up.
    return Array.from({ length: height }, (_, i) =>
        i >= thumbStart && i < thumbStart + thumbSize ? (
            <Text key={i} backgroundColor={active ? theme.brand.ring : theme.text.tertiary}>
                {" "}
            </Text>
        ) : (
            <Text key={i} color={theme.border.strong}>
                │
            </Text>
        ),
    )
}
