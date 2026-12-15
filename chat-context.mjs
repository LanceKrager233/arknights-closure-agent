// Keep the transcript intact in the browser. Only send recent text to the model.
export function modelHistory(history) {
  if (!Array.isArray(history)) return [];
  return history.slice(-12).flatMap(item => {
    if (!["user", "assistant"].includes(item?.role) || typeof item.content !== "string") return [];
    let content = item.content.trim();
    if (content.length > 2000) {
      content = content.slice(0, 1998).replace(/[\uD800-\uDBFF]$/, "") + "…";
    }
    return content ? [{ role: item.role, content }] : [];
  });
}
