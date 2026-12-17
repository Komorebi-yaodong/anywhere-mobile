import {useThemedStyles, useTheme} from './theme';
import React, {useMemo, useState} from 'react';
import {Linking, ScrollView, StyleSheet, Text, View, type TextStyle} from 'react-native';
import {MarkdownFormula} from './MarkdownFormula';
import {parseMarkdown, safeMarkdownLink, type MarkdownNode} from './markdownParser';

import {MarkdownCodeBlock} from './MarkdownCodeBlock';

const C = {text: '#292724', muted: '#79746C', line: '#DDD6CB', code: '#EAE5DC', primary: '#C96849', header: '#EDE8DE'};

function InlineNodes({nodes, color, width, fontSize}: {nodes: MarkdownNode[]; color: string; width: number; fontSize: number}) {
  const styles = useThemedStyles(baseStyles);
  return <>{nodes.map((node, index) => {
    const key = `${node.type}-${index}`;
    const children = <InlineNodes nodes={node.children} color={color} width={width} fontSize={fontSize} />;
    switch (node.type) {
      case 'math_inline': return <MarkdownFormula key={key} inline content={node.content} color={color} availableWidth={width} fontSize={fontSize} />;
      case 'strong': return <Text key={key} style={styles.bold}>{children}</Text>;
      case 'em': return <Text key={key} style={styles.italic}>{children}</Text>;
      case 's': return <Text key={key} style={styles.strike}>{children}</Text>;
      case 'code_inline': return <Text key={key} style={styles.inlineCode}>{node.content}</Text>;
      case 'link': {
        const href = safeMarkdownLink(node.attrs.href || '');
        return <Text key={key} style={href ? styles.link : undefined} onPress={href ? () => Linking.openURL(href).catch(() => undefined) : undefined}>{children}</Text>;
      }
      case 'softbreak': case 'hardbreak': return <Text key={key}>{'\n'}</Text>;
      default: return <React.Fragment key={key}>{node.children.length ? children : node.content}</React.Fragment>;
    }
  })}</>;
}

function hasMath(nodes: MarkdownNode[]): boolean {
  return nodes.some(node => node.type === 'math_inline' || hasMath(node.children));
}
function Paragraph({nodes, color, style}: {nodes: MarkdownNode[]; color: string; style?: TextStyle}) {
  const styles = useThemedStyles(baseStyles);
  const [width, setWidth] = useState(0);
  const math = hasMath(nodes);
  const paragraph = <Text selectable style={[styles.text, {color}, style, math && {lineHeight: undefined}]}>
    <InlineNodes nodes={nodes} color={color} width={width} fontSize={style?.fontSize || 15} />
  </Text>;
  // Measure the actual list item/table cell, not the device screen. The one
  // native Text paragraph owns wrapping, emphasis, links and inline views.
  return math ? <View style={styles.mathColumn} onLayout={event => setWidth(event.nativeEvent.layout.width)}>{paragraph}</View> : paragraph;
}
function tableRows(node: MarkdownNode): MarkdownNode[] {
  return node.children.flatMap(child => child.type === 'tr' ? [child] : tableRows(child));
}
function AdaptiveMathBlock({content, color}: {content: string; color: string}) {
  const styles = useThemedStyles(baseStyles);
  const [width, setWidth] = useState(0);
  return <View accessibilityLabel="自适应块级公式" testID="自适应块级公式容器" style={styles.displayMathFrame}
    onLayout={event => setWidth(event.nativeEvent.layout.width)}>
    <MarkdownFormula content={content} color={color} availableWidth={width} />
  </View>;
}

function Table({node, color}: {node: MarkdownNode; color: string}) {
  const styles = useThemedStyles(baseStyles);
  const [available, setAvailable] = useState(280);
  const [contentHeight, setContentHeight] = useState<number>();
  const rows = tableRows(node);
  const columns = Math.max(1, ...rows.map(row => row.children.length));
  const width = Math.max(112, Math.min(220, Math.floor(available / Math.min(columns, 3))));
  return <View accessibilityLabel="Markdown 表格" style={styles.tableFrame} onLayout={event => setAvailable(Math.max(1, event.nativeEvent.layout.width))}>
    <ScrollView horizontal nestedScrollEnabled removeClippedSubviews={false} showsHorizontalScrollIndicator keyboardShouldPersistTaps="handled" style={[styles.tableScroll, {height: contentHeight || Math.max(1, rows.length) * 44}]} contentContainerStyle={styles.tableContent}>
      <View accessibilityLabel="表格内容" style={[styles.table, {width: columns * width}]} onLayout={event => {
        const height = Math.ceil(event.nativeEvent.layout.height);
        if (Number.isFinite(height) && height > 0) setContentHeight(current => current === height ? current : height);
      }}>
        {rows.map((row, index) => <View key={index} accessibilityLabel={`表格第 ${index + 1} 行`} style={styles.tableRow}>
          {Array.from({length: columns}, (_, column) => {
            const cell = row.children[column];
            const header = cell?.type === 'th';
            const align = /text-align:\s*(left|center|right)/.exec(cell?.attrs.style || '')?.[1] as TextStyle['textAlign'];
            return <View key={column} accessibilityLabel={header ? '表头' : '单元格'} style={[styles.cell, header && styles.headerCell, {width}]}>
              <Paragraph nodes={cell?.children.flatMap(child => child.type === 'inline' ? child.children : [child]) || []} color={color} style={StyleSheet.flatten([header ? styles.headerText : styles.cellText, {textAlign: align || 'left'}])} />
            </View>;
          })}
        </View>)}
      </View>
    </ScrollView>
  </View>;
}

function Blocks({nodes, color}: {nodes: MarkdownNode[]; color: string}) {
  const styles = useThemedStyles(baseStyles);
  return <>{nodes.map((node, index) => {
    const key = `${node.type}-${index}`;
    switch (node.type) {
      case 'paragraph': case 'heading':
        return <Paragraph key={key} nodes={node.children.flatMap(child => child.type === 'inline' ? child.children : [child])} color={color} style={node.type === 'heading' ? node.tag === 'h1' ? styles.h1 : node.tag === 'h2' ? styles.h2 : styles.heading : undefined} />;
      case 'inline': return <Paragraph key={key} nodes={node.children} color={color} />;
      case 'fence': case 'code_block': return <MarkdownCodeBlock key={key} content={node.content} language={node.info} />;
      case 'blockquote': return <View key={key} style={styles.quote}><Blocks nodes={node.children} color={color} /></View>;
      case 'bullet_list': case 'ordered_list': return <View key={key} style={styles.list}>{node.children.map((item, itemIndex) => <View key={itemIndex} style={styles.listRow}><Text style={[styles.marker, {color}]}>{node.type === 'ordered_list' ? `${Number(node.attrs.start || 1) + itemIndex}.` : '•'}</Text><View style={styles.listBody}><Blocks nodes={item.children} color={color} /></View></View>)}</View>;
      case 'table': return <Table key={key} node={node} color={color} />;
      case 'hr': return <View key={key} accessibilityLabel="分隔线" style={styles.rule} />;
      case 'math_block': return <AdaptiveMathBlock key={key} content={node.content} color={color} />;
      default: return node.children.length ? <View key={key}><Blocks nodes={node.children} color={color} /></View> : node.content ? <Text key={key} selectable style={[styles.text, {color}]}>{node.content}</Text> : null;
    }
  })}</>;
}
export function NativeMarkdown({value, color = C.text}: {value: string; color?: string}) {
  const styles = useThemedStyles(baseStyles);
  const theme = useTheme();
  color = theme.color(color);
  const nodes = useMemo(() => parseMarkdown(value), [value]);
  return <View style={styles.root}><Blocks nodes={nodes} color={color} /></View>;
}
const baseStyles = StyleSheet.create({
  root: {width: '100%', gap: 9, minWidth: 0, maxWidth: '100%', flexGrow: 0, flexShrink: 0},
  text: {fontSize: 15, lineHeight: 23, flexGrow: 0, flexShrink: 0},
  bold: {fontWeight: '800'}, italic: {fontStyle: 'italic'}, strike: {textDecorationLine: 'line-through'},
  inlineCode: {fontFamily: 'monospace', fontSize: 13, color: '#80533E', backgroundColor: C.code},
  link: {color: C.primary, textDecorationLine: 'underline'},
  mathColumn: {maxWidth: '100%', minWidth: 0, alignSelf: 'stretch'},
  displayMathFrame: {width: '100%', maxWidth: '100%', minWidth: 0, minHeight: 24, marginVertical: 2, alignItems: 'center', justifyContent: 'center', overflow: 'hidden'},
  quote: {minWidth: 0, flexGrow: 0, flexShrink: 0, borderLeftWidth: 3, borderLeftColor: C.line, paddingLeft: 10, gap: 7},
  list: {minWidth: 0, flexGrow: 0, flexShrink: 0, gap: 5}, listRow: {flexDirection: 'row', alignItems: 'flex-start', flexGrow: 0, flexShrink: 0, gap: 7}, marker: {minWidth: 20, fontSize: 15, lineHeight: 23}, listBody: {flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, gap: 5},
  rule: {height: 1, backgroundColor: C.line, marginVertical: 4},
  tableFrame: {width: '100%', maxWidth: '100%', minWidth: 0, flexGrow: 0, flexShrink: 0, borderWidth: 1, borderColor: C.line, borderRadius: 8, overflow: 'hidden'},
  tableContent: {alignItems: 'flex-start'},

  tableScroll: {maxWidth: '100%', flexGrow: 0, flexShrink: 0}, table: {alignSelf: 'flex-start', flexGrow: 0, flexShrink: 0}, tableRow: {flexDirection: 'row', alignItems: 'stretch'},
  cell: {padding: 9, borderRightWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: C.line, justifyContent: 'center'},
  headerCell: {backgroundColor: C.header},
  headerText: {fontWeight: '700'}, cellText: {fontWeight: '400'},
  h1: {fontSize: 23, fontWeight: '800', lineHeight: 32},
  h2: {fontSize: 20, fontWeight: '800', lineHeight: 28},
  heading: {fontSize: 17, fontWeight: '800', lineHeight: 28},

});
