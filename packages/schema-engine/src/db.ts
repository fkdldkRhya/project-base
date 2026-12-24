// PostgreSQL 접속. 엔진은 이 작은 면만 쓴다(시험·주입이 쉽도록).
import pg from "pg";

export interface Db {
  query<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  end(): Promise<void>;
}

export async function connectDb(url: string): Promise<Db> {
  const client = new pg.Client({ connectionString: url, application_name: "app-schema" });
  await client.connect();
  return {
    async query<T>(sql: string, params: readonly unknown[] = []): Promise<T[]> {
      const r = await client.query(sql, params as unknown[]);
      return r.rows as T[];
    },
    end: () => client.end(),
  };
}
