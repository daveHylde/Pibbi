/**
 * How an app names itself in OpenRouter's app attribution (https://openrouter.ai/docs/app-attribution). Sent only to
 * the `openrouter` backend, as request headers that carry no key and no submitted content.
 */
export interface Attribution {
    /** The app's URL, sent as `HTTP-Referer`; OpenRouter identifies the app by it. */
    readonly url: string;
    /** The app's display name in OpenRouter's rankings, sent as `X-OpenRouter-Title`. */
    readonly title?: string;
    /** At most two category slugs, such as `cli-agent` or `ide-extension`, sent as `X-OpenRouter-Categories`. */
    readonly categories?: readonly string[];
    /** True asks OpenRouter to create the app hidden, sent as `X-OpenRouter-App-Visibility: hidden`. An app that already exists keeps its visibility. */
    readonly hidden?: boolean;
}
/**
 * The OpenRouter app-attribution headers for `attribution`, or for pi-typesafe when it is omitted. A caller's value
 * replaces the default whole: a field it leaves out is not sent. Messages never quote a caller value, because a URL
 * can carry credentials in its user info.
 */
export declare function attributionHeaders(attribution?: Attribution): Record<string, string>;
