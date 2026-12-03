package app.palmpc.security

import okio.ByteString.Companion.toByteString

/** Protocol §2: base64url without `=` padding for fp, sec, ETags and cursors. */
internal fun ByteArray.toBase64UrlNoPad(): String =
    toByteString().base64Url().trimEnd('=')
