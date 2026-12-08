/**
 * Touch targets (third blind check, §22.6 #4: the assistant panel's controls were 24–37 px tall on a phone): at least
 * 44 px on a coarse pointer (a finger) and on a phone-wide screen; a mouse keeps the compact size. `TAP` for a control
 * that is wide enough already (a word or two), `TAP_SQ` for an icon or a short word, which needs the width too.
 */
export const TAP = "max-sm:min-h-11 pointer-coarse:min-h-11";
export const TAP_SQ = "max-sm:min-h-11 max-sm:min-w-11 pointer-coarse:min-h-11 pointer-coarse:min-w-11";
