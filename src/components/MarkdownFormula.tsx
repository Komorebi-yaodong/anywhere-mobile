import React, {useEffect, useState} from 'react';
import {ScrollView, StyleSheet, Text, useWindowDimensions, View} from 'react-native';
import {MathRenderer, type RenderResult} from 'react-native-latex-text';
import {SvgXml} from 'react-native-svg';

export function formulaBody(value: string): string {
  for (const [open, close] of [['$$', '$$'], ['\\[', '\\]'], ['\\(', '\\)'], ['$', '$']]) {
    if (value.startsWith(open) && value.endsWith(close)) return value.slice(open.length, -close.length).trim();
  }
  return value.trim();
}

// MathJax reports ex, not pixels. Keep a readable natural size for long
// equations; only their local viewport can scroll, not the message/list.
export function formulaLayout(result: Pick<RenderResult, 'width' | 'height'>, limit: number, ex: number) {
  const w = result.width * ex, h = result.height * ex;
  if (![w, h, limit].every(n => Number.isFinite(n) && n > 0)) return null;
  const fit = limit / w;
  const scrollable = fit < 0.8;
  const scale = scrollable ? 1 : Math.min(fit, 1);
  return {width: w * scale, height: h * scale, viewport: Math.min(limit, w), scrollable};
}

export function MarkdownFormula({content, color, availableWidth, fontSize = 15, inline = false}: {
  content: string; color: string; availableWidth: number; fontSize?: number; inline?: boolean;
}) {
  const latex = formulaBody(content);
  // The shared WebView always uses display:true. Choose the TeX style for the
  // token, not the whole paragraph (e.g. a sum in prose versus a display sum).
  const source = inline && !content.startsWith('$$') && !content.startsWith('\\[') ? '\\textstyle ' + latex : latex;
  const {fontScale} = useWindowDimensions();
  const ex = fontSize * (fontScale || 1) * (7 / 15);
  const [entry, setEntry] = useState<{source: string; color: string; result: RenderResult}>();
  useEffect(() => {
    let live = true;
    MathRenderer.Render(source, result => {
      if (live && Number.isFinite(result.width) && Number.isFinite(result.height) && result.width > 0 && result.height > 0)
        setEntry({source, color, result});
    }, {color});
    return () => { live = false; };
  }, [source, color]);
  const result = entry?.source === source && entry.color === color ? entry.result : undefined;
  const limit = availableWidth - 2;
  const layout = result ? formulaLayout(result, limit, ex) : null;
  if (!layout || !result) {
    // A long TeX source can wrap into ten lines and then shrink back to a
    // single SVG. Reserve one local line while waiting. A failed conversion
    // stays readable/copyable as source rather than an endless spinner.
    if (latex.length < 16) return <Text style={{color}}>{latex}</Text>;
    if (limit <= 0) return <Text accessibilityLabel={latex} style={{color}}>…</Text>;
    const glyphs = latex.replace(/\\[a-zA-Z]+/g, 'x').replace(/[{}_^]/g, '').length;
    const box = {width: Math.min(limit, Math.max(3, glyphs) * ex * 1.15), height: Math.ceil(ex * 3.2)};
    return <View collapsable={false} style={box}>
      <ScrollView horizontal nestedScrollEnabled removeClippedSubviews={false} style={[styles.scroll, box]}>
        <Text selectable numberOfLines={1} style={{fontSize, color}}>{latex}</Text>
      </ScrollView>
    </View>;
  }
  const graphic = <SvgXml testID="公式 SVG" xml={result.svg} width={layout.width} height={layout.height} />;
  const box = {width: layout.viewport, height: layout.height};
  // RN Fabric needs exact dimensions for a view used as a text attachment.
  return <View testID={inline ? '行内公式' : '块级公式'} collapsable={false} accessible={!layout.scrollable} accessibilityLabel={latex} style={box}>
    {layout.scrollable ? <ScrollView horizontal nestedScrollEnabled removeClippedSubviews={false}
      accessibilityLabel={'可横向滑动的公式：' + latex} showsHorizontalScrollIndicator
      style={[styles.scroll, box]} contentContainerStyle={styles.scrollContent}>
      {graphic}
    </ScrollView> : graphic}
  </View>;
}
const styles = StyleSheet.create({
  scroll: {flexGrow: 0, flexShrink: 0},
  scrollContent: {alignItems: 'center'},
});
