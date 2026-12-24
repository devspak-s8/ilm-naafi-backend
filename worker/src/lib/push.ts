import type { Env } from "./env";
import { sendFcmToUser, type PushNotificationPayload } from "./fcm";
import { sendPush } from "./webpush";

/**
 * Send a notification to every registered device for a user:
 *   - Web Push subscriptions (browser/PWA), when VAPID is configured.
 *   - Native FCM devices (Android/iOS Flutter app), when FCM is configured.
 * Never throws: one failed device must not stop delivery to the others.
 */
export async function pushToUser(
	env: Env,
	userId: string,
	payload: PushNotificationPayload,
): Promise<void> {
	await Promise.allSettled([
		sendWebPushToUser(env, userId, payload),
		sendFcmToUser(env, userId, payload),
	]);
}

async function sendWebPushToUser(
	env: Env,
	userId: string,
	payload: PushNotificationPayload,
): Promise<void> {
	if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_JWK) return;
	try {
		const subs = (await env.DB.prepare(
			"SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?",
		)
			.bind(userId)
			.all()) as unknown as {
			results: { endpoint: string; p256dh: string; auth: string }[];
		};
		const body = JSON.stringify({
			type: payload.type,
			title: payload.title,
			body: payload.body,
			data: payload.data ?? null,
			sound: payload.sound,
			channel: payload.channel,
			route: payload.route,
		});
		for (const sub of subs.results) {
			try {
				await sendPush(env, sub, body);
			} catch (e) {
				console.error("web push send failed for subscription", e);
			}
		}
	} catch (e) {
		console.error("web push preparation failed", e);
	}
}
