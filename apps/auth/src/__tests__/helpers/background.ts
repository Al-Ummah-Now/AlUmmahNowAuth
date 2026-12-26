/** An execution context whose waitUntil work a test can wait for: what runs after the answer. */
export function backgroundContext() {
	const work: Promise<unknown>[] = [];
	return {
		ctx: () =>
			({
				waitUntil: (p: Promise<unknown>) => void work.push(p.catch(() => {})),
				passThroughOnException: () => {},
			}) as unknown as ExecutionContext,
		settle: async () => {
			while (work.length) await Promise.all(work.splice(0));
		},
	};
}
