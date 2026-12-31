import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { LineChart, type ChartData } from './charts';

const cats = ['a', 'b', 'c', 'd', 'e'].map((key) => ({ key, label: key, color: '#fff' }));
const chart = (values: (number | null)[], area = false) => {
  const data: ChartData = { cats, series: [{ key: 's', label: 'S', color: '#123456' }], get: (c) => { const v = values[cats.findIndex((x) => x.key === c)]; return v === null ? null : { v }; }, fmt: String };
  return renderToStaticMarkup(<LineChart data={data} area={area} stacked={false} ev={{ tip: () => {}, pick: () => {}, focus: null }} />);
};

it('a value with nothing beside it is a dot: a line needs two', () => {
  expect(chart([1, 2, null, 5, null]).match(/<circle/g)).toHaveLength(1);
  expect(chart([1, 2, 3, 4, 5])).not.toContain('<circle');
});

it('the area leaves out where nothing is known, as the line does', () => {
  const fill = /<path d="([^"]*)" fill="#123456"/.exec(chart([1, 2, null, 4, 5], true))![1];
  expect(fill.match(/Z/g)).toHaveLength(2);
});
