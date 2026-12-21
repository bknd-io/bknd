import type { DB as DefaultDB, EntityRelation, PrimaryFieldType } from "bknd";
import { $console } from "bknd/utils";
import { type EmitsEvents, EventManager } from "core/events";
import { type SelectQueryBuilder, sql } from "kysely";
import { InvalidSearchParamsException } from "../../errors";
import { MutatorEvents, RepositoryEvents } from "../../events";
import { type RepoQuery, getRepoQueryTemplate } from "data/server/query";
import {
   type Entity,
   type EntityData,
   type EntityManager,
   WhereBuilder,
   WithBuilder,
} from "../index";
import type { Guard, GuardContext } from "auth/authorize/Guard";
import type { WhereQuery } from "./WhereBuilder";
import { JoinBuilder } from "./JoinBuilder";
import { RepositoryResult, type RepositoryResultOptions } from "./RepositoryResult";
import * as DataPermissions from "data/permissions";

export type RepositoryQB = SelectQueryBuilder<any, any, any>;

export type RepositoryOptions = {
   silent?: boolean;
   includeCounts?: boolean;
   emgr?: EventManager<any>;
};

export class Repository<TBD extends object = DefaultDB, TB extends keyof TBD = any>
   implements EmitsEvents
{
   static readonly Events = RepositoryEvents;
   emgr: EventManager<typeof Repository.Events>;

   constructor(
      public em: EntityManager<TBD>,
      public entity: Entity,
      protected options: RepositoryOptions = {},
   ) {
      this.emgr = options?.emgr ?? new EventManager(MutatorEvents);
   }

   private cloneFor(entity: Entity, opts: Partial<RepositoryOptions> = {}) {
      return new Repository(this.em, this.em.entity(entity), {
         ...this.options,
         ...opts,
         emgr: this.emgr,
      });
   }

   private get conn() {
      return this.em.connection.kysely;
   }

   private checkIndex(entity: string, field: string, clause: string) {
      const indexed = this.em.getIndexedFields(entity).map((f) => f.name);
      if (!indexed.includes(field) && this.options?.silent !== true) {
         $console.warn(`Field "${entity}.${field}" used in "${clause}" is not indexed`);
      }
   }

   private isHiddenForRead(entityName: string, field: string): boolean {
      const f = this.em.entity(entityName).getField(field);
      return typeof f !== "undefined" && f.isHidden("read");
   }

   // prefix every top-level filter key with `prefix.` so an RLS filter for a
   // joined entity is applied under that entity's SQL alias in the where clause
   private prefixFilterKeys(filter: WhereQuery, prefix: string): WhereQuery {
      const result: WhereQuery = {};
      for (const [key, value] of Object.entries(filter)) {
         if (key === "$or") {
            (result as any).$or = this.prefixFilterKeys(value as WhereQuery, prefix);
         } else if (key.startsWith("$")) {
            throw new Error(`Unsupported filter operand in RLS filter: ${key}`);
         } else {
            result[`${prefix}.${key}` as any] = value;
         }
      }
      return result;
   }

   getValidOptions(
      options?: Partial<RepoQuery>,
      opts?: { skipHiddenValidation?: boolean },
   ): RepoQuery {
      const entity = this.entity;
      // @todo: if not cloned deep, it will keep references and error if multiple requests come in
      const validated = {
         ...structuredClone(getRepoQueryTemplate()),
         sort: entity.getDefaultSort(),
         select: entity.getSelect(),
      } satisfies Required<RepoQuery>;

      if (!options) return validated;

      const skipHidden = opts?.skipHiddenValidation === true;

      if (options.sort) {
         if (!validated.select.includes(options.sort.by)) {
            throw new InvalidSearchParamsException(`Invalid sort field "${options.sort.by}"`);
         }
         if (!["asc", "desc"].includes(options.sort.dir!)) {
            throw new InvalidSearchParamsException(`Invalid sort direction "${options.sort.dir}"`);
         }

         this.checkIndex(entity.name, options.sort.by, "sort");
         validated.sort = {
            dir: options.sort.dir ?? "asc",
            by: options.sort.by,
         };
      }

      if (options.select && options.select.length > 0) {
         const invalid = options.select.filter((field) => !validated.select.includes(field));

         if (invalid.length > 0) {
            throw new InvalidSearchParamsException(
               `Invalid select field(s): ${invalid.join(", ")}`,
            ).context({
               entity: entity.name,
               valid: validated.select,
            });
         }

         validated.select = options.select;
      }

      if (options.with) {
         const depth = WithBuilder.validateWiths(this.em, entity.name, options.with);
         // @todo: determine allowed depth
         validated.with = options.with;
      }

      // add explicit joins. Implicit joins are added in `where` builder
      if (options.join && options.join.length > 0) {
         for (const entry of options.join) {
            const related = this.em.relationOf(entity.name, entry);
            if (!related) {
               throw new InvalidSearchParamsException(
                  `JOIN: "${entry}" is not a relation of "${entity.name}"`,
               );
            }

            validated.join.push(entry);
         }
      }

      if (options.where) {
         // @todo: auto-alias base entity when using joins! otherwise "id" is ambiguous
         const aliases = [entity.name];
         if (validated.join?.length > 0) {
            aliases.push(...JoinBuilder.getJoinedEntityNames(this.em, entity, validated.join));
         }

         // @todo: add tests for aliased fields in where
         const invalid = WhereBuilder.getPropertyNames(options.where).filter((field) => {
            if (field.includes(".")) {
               const [alias, prop] = field.split(".") as [string, string];
               // check aliases first (added joins)
               if (aliases.includes(alias)) {
                  this.checkIndex(alias, prop, "where");
                  return (
                     (skipHidden ? false : this.isHiddenForRead(alias, prop)) ||
                     !this.em.entity(alias).getField(prop)
                  );
               }
               // check if alias (entity) exists
               if (!this.em.hasEntity(alias)) {
                  return true;
               }
               // check related fields for auto join
               const related = this.em.relationOf(entity.name, alias);
               if (related) {
                  const other = related.other(entity);
                  const f = other.entity.getField(prop);
                  if (f) {
                     // if related field is found, add join to validated options
                     if (!skipHidden && this.isHiddenForRead(other.entity.name, prop)) {
                        return true;
                     }
                     validated.join?.push(alias);
                     this.checkIndex(alias, prop, "where");
                     return false;
                  }
               }

               return true;
            }

            this.checkIndex(entity.name, field, "where");
            return (
               (skipHidden ? false : this.isHiddenForRead(entity.name, field)) ||
               typeof entity.getField(field) === "undefined"
            );
         });

         if (invalid.length > 0) {
            throw new InvalidSearchParamsException(
               `Invalid where field(s): ${invalid.join(", ")}`,
            ).context({ aliases, entity: entity.name });
         }

         validated.where = options.where;
      }

      // pass unfiltered
      if (options.limit) validated.limit = options.limit;
      if (options.offset) validated.offset = options.offset;

      return validated;
   }

   protected async performQuery<T = EntityData[]>(
      qb: RepositoryQB,
      opts?: RepositoryResultOptions,
      execOpts?: { includeCounts?: boolean; rlsFilter?: WhereQuery },
   ): Promise<RepositoryResult<T>> {
      const result = new RepositoryResult(this.em, this.entity, {
         silent: this.options.silent,
         rlsFilter: execOpts?.rlsFilter,
         ...opts,
      });
      return (await result.execute(qb, {
         includeCounts: execOpts?.includeCounts ?? this.options.includeCounts,
      })) as any;
   }

   private async triggerFindBefore(entity: Entity, options: RepoQuery): Promise<void> {
      const event =
         options.limit === 1
            ? Repository.Events.RepositoryFindOneBefore
            : Repository.Events.RepositoryFindManyBefore;
      await this.emgr.emit(new event({ entity, options }));
   }

   private async triggerFindAfter(
      entity: Entity,
      options: RepoQuery,
      data: EntityData[],
   ): Promise<void> {
      if (options.limit === 1) {
         await this.emgr.emit(
            new Repository.Events.RepositoryFindOneAfter({ entity, options, data }),
         );
      } else {
         await this.emgr.emit(
            new Repository.Events.RepositoryFindManyAfter({ entity, options, data }),
         );
      }
   }

   protected async single(
      qb: RepositoryQB,
      options: RepoQuery,
      config?: { rlsFilter?: WhereQuery },
   ): Promise<RepositoryResult<TBD[TB] | undefined>> {
      await this.triggerFindBefore(this.entity, options);
      const result = await this.performQuery(
         qb,
         { single: true },
         { rlsFilter: config?.rlsFilter },
      );
      await this.triggerFindAfter(this.entity, options, result.data);
      return result as any;
   }

   addOptionsToQueryBuilder(
      _qb?: RepositoryQB,
      _options?: Partial<RepoQuery>,
      config?: {
         validate?: boolean;
         ignore?: (keyof RepoQuery)[];
         alias?: string;
         defaults?: Pick<RepoQuery, "limit" | "offset">;
         rlsFilter?: WhereQuery;
         guard?: Guard;
         c?: GuardContext;
         skipHiddenValidation?: boolean;
         constraints?: WhereQuery[];
      },
   ) {
      const entity = this.entity;
      let qb = _qb ?? (this.conn.selectFrom(entity.name) as RepositoryQB);

      const options =
         config?.validate !== false
            ? this.getValidOptions(_options, { skipHiddenValidation: config?.skipHiddenValidation })
            : ((_options ?? {}) as RepoQuery);
      if (!options) return qb;

      const alias = config?.alias ?? entity.name;
      const aliased = (field: string) => `${alias}.${field}`;
      const ignore = config?.ignore ?? [];
      const defaults = {
         limit: 10,
         offset: 0,
         ...config?.defaults,
      };

      if (!ignore.includes("select") && options.select) {
         qb = qb.select(entity.getAliasedSelectFrom(options.select, alias));
      }

      if (!ignore.includes("with") && options.with) {
         qb = WithBuilder.addClause(this.em, qb, entity, options.with, config?.guard, config?.c);
      }

      if (!ignore.includes("join") && options.join) {
         qb = JoinBuilder.addClause(this.em, qb, entity, options.join);
      }

      // add user where if present
      if (!ignore.includes("where") && options.where) {
         qb = WhereBuilder.addClause(qb, options.where);
      }

      // apply RLS filter as an independent outer AND clause (<user> AND <rls>)
      // so a top-level $or in the user query cannot bypass row-level security
      if (!ignore.includes("where") && config?.rlsFilter) {
         qb = WhereBuilder.addClause(qb, config.rlsFilter);
      }

      // apply trusted server-side constraints (e.g. reference queries) as
      // independent outer AND clauses so user filters (including top-level $or)
      // cannot bypass or override them
      if (!ignore.includes("where") && config?.constraints?.length) {
         for (const constraint of config.constraints) {
            qb = WhereBuilder.addClause(qb, constraint);
         }
      }

      // apply joined-entity RLS filters as independent outer AND clauses,
      // so a where clause on a joined alias cannot act as a predicate oracle
      // over related rows outside the caller's read scope
      if (
         !ignore.includes("where") &&
         config?.guard &&
         config?.c &&
         options.join &&
         options.join.length > 0
      ) {
         for (const join of options.join) {
            const relation = this.em.relationOf(entity.name, join);
            if (!relation) continue;
            const other = relation.other(entity);

            // verify the caller has read access on the joined entity
            config.guard.granted(DataPermissions.entityRead, config.c, {
               entity: other.entity.name,
            });

            const { filter } = config.guard.filters(DataPermissions.entityRead, config.c, {
               entity: other.entity.name,
            });
            if (filter) {
               qb = WhereBuilder.addClause(qb, this.prefixFilterKeys(filter, other.entity.name));
            }
         }
      }

      if (!ignore.includes("limit")) {
         qb = qb.limit(options.limit ?? defaults.limit);
         if (!ignore.includes("offset")) qb = qb.offset(options.offset ?? defaults.offset);
      }

      // sorting
      if (!ignore.includes("sort")) {
         qb = qb.orderBy(aliased(options.sort?.by ?? "id"), options.sort?.dir ?? "asc");
      }

      return qb as RepositoryQB;
   }

   private buildQuery(
      _options?: Partial<RepoQuery>,
      ignore: (keyof RepoQuery)[] = [],
      config?: {
         rlsFilter?: WhereQuery;
         guard?: Guard;
         c?: GuardContext;
         skipHiddenValidation?: boolean;
         constraints?: WhereQuery[];
         validate?: boolean;
      },
   ): { qb: RepositoryQB; options: RepoQuery } {
      const entity = this.entity;
      const options =
         config?.validate !== false
            ? this.getValidOptions(_options, { skipHiddenValidation: config?.skipHiddenValidation })
            : ((_options ?? {}) as RepoQuery);

      return {
         qb: this.addOptionsToQueryBuilder(undefined, options, {
            ignore,
            alias: entity.name,
            // already done
            validate: false,
            rlsFilter: config?.rlsFilter,
            guard: config?.guard,
            c: config?.c,
            skipHiddenValidation: config?.skipHiddenValidation,
            constraints: config?.constraints,
         }),
         options,
      };
   }

   async findId(
      id: PrimaryFieldType,
      _options?: Partial<Omit<RepoQuery, "where" | "limit" | "offset">>,
      config?: {
         rlsFilter?: WhereQuery;
         guard?: Guard;
         c?: GuardContext;
         skipHiddenValidation?: boolean;
      },
   ): Promise<RepositoryResult<TBD[TB] | undefined>> {
      if (typeof id === "undefined" || id === null) {
         throw new InvalidSearchParamsException("id is required");
      }

      return this.findOne({ [this.entity.getPrimaryField().name]: id }, _options, config);
   }

   async findOne(
      where: RepoQuery["where"],
      _options?: Partial<Omit<RepoQuery, "where" | "limit" | "offset">>,
      config?: {
         rlsFilter?: WhereQuery;
         guard?: Guard;
         c?: GuardContext;
         skipHiddenValidation?: boolean;
         validate?: boolean;
      },
   ): Promise<RepositoryResult<TBD[TB] | undefined>> {
      const { qb, options } = this.buildQuery({ ..._options, where, limit: 1 }, [], config);

      return (await this.single(qb, options, { rlsFilter: config?.rlsFilter })) as any;
   }

   async findMany(
      _options?: Partial<RepoQuery>,
      config?: {
         rlsFilter?: WhereQuery;
         guard?: Guard;
         c?: GuardContext;
         skipHiddenValidation?: boolean;
         constraints?: WhereQuery[];
      },
   ): Promise<RepositoryResult<TBD[TB][]>> {
      const { qb, options } = this.buildQuery(_options, [], config);
      await this.triggerFindBefore(this.entity, options);

      const res = await this.performQuery(qb, undefined, { rlsFilter: config?.rlsFilter });

      await this.triggerFindAfter(this.entity, options, res.data);
      return res as any;
   }

   getEntityByReference(reference: string): { entity: Entity; relation: EntityRelation } {
      const listable_relations = this.em.relations.listableRelationsOf(this.entity);
      const relation = listable_relations.find((r) => r.ref(reference).reference === reference);
      if (!relation) {
         throw new Error(
            `Relation "${reference}" not found or not listable on entity "${this.entity.name}"`,
         );
      }
      return {
         entity: relation.other(this.entity).entity,
         relation,
      };
   }

   // @todo: add unit tests, specially for many to many
   async findManyByReference(
      id: PrimaryFieldType,
      reference: string,
      _options?: Partial<Omit<RepoQuery, "limit" | "offset">>,
      config?: {
         rlsFilter?: WhereQuery;
         guard?: Guard;
         c?: GuardContext;
         skipHiddenValidation?: boolean;
      },
   ): Promise<RepositoryResult<EntityData>> {
      const { entity: newEntity, relation } = this.getEntityByReference(reference);
      const refQueryOptions = relation.getReferenceQuery(newEntity, id as number, reference);
      if (!("where" in refQueryOptions) || Object.keys(refQueryOptions.where as any).length === 0) {
         throw new Error(
            `Invalid reference query for "${reference}" on entity "${newEntity.name}"`,
         );
      }

      const childRepo = this.cloneFor(newEntity);

      // defense in depth: also enforce the child entity read permission
      if (config?.guard && config?.c) {
         config.guard.granted(DataPermissions.entityRead, config.c, {
            entity: newEntity.name,
            id,
         } as any);
      }

      // Validate user-supplied options against the CHILD entity with hidden-field
      // checks always enabled. Server-generated constraints (including hidden
      // polymorphic fields) are applied separately below.
      const userOptions = _options
         ? childRepo.getValidOptions(_options, { skipHiddenValidation: false })
         : undefined;

      // Server-generated reference constraints (including hidden polymorphic
      // fields) are applied as separate outer AND clauses, not merged into the
      // user's where object. This prevents top-level $or from bypassing them
      // and prevents user options from overriding server joins.
      const { where: refWhere, join: refJoin, ...refRest } = refQueryOptions as any;
      const serverJoins: string[] = Array.isArray(refJoin) ? refJoin : [];
      const mergedJoins = Array.from(new Set([...(userOptions?.join ?? []), ...serverJoins]));

      const findManyOptions: Partial<RepoQuery> = {
         ...refRest,
         ...(userOptions ?? {}),
         join: mergedJoins,
      };

      const { skipHiddenValidation: _skipHiddenValidation, ...safeConfig } = config ?? {};
      return childRepo.findMany(findManyOptions, {
         ...safeConfig,
         constraints: refWhere ? [refWhere as WhereQuery] : undefined,
      }) as any;
   }

   async count(
      where?: RepoQuery["where"],
      config?: {
         rlsFilter?: WhereQuery;
         guard?: Guard;
         c?: GuardContext;
         skipHiddenValidation?: boolean;
      },
   ): Promise<RepositoryResult<{ count: number }>> {
      const entity = this.entity;
      const options = this.getValidOptions(
         { where },
         { skipHiddenValidation: config?.skipHiddenValidation },
      );

      const selector = this.conn.fn.count<number>(sql`*`).as("count");
      let qb = this.conn.selectFrom(entity.name).select(selector);

      // add where if present
      if (options.where) {
         qb = WhereBuilder.addClause(qb, options.where);
      }

      // apply RLS filter as an independent outer AND clause
      if (config?.rlsFilter) {
         qb = WhereBuilder.addClause(qb, config.rlsFilter);
      }

      return await this.performQuery(
         qb,
         {
            hydrator: (rows) => ({ count: rows[0]?.count ?? 0 }),
         },
         { includeCounts: false },
      );
   }

   async exists(
      where: Required<RepoQuery>["where"],
      config?: {
         rlsFilter?: WhereQuery;
         guard?: Guard;
         c?: GuardContext;
         skipHiddenValidation?: boolean;
      },
   ): Promise<RepositoryResult<{ exists: boolean }>> {
      const entity = this.entity;
      const options = this.getValidOptions(
         { where },
         { skipHiddenValidation: config?.skipHiddenValidation },
      );

      const selector = this.conn.fn.count<number>(sql`*`).as("count");
      let qb = this.conn.selectFrom(entity.name).select(selector);

      // add mandatory where
      qb = WhereBuilder.addClause(qb, options.where!).limit(1);

      // apply RLS filter as an independent outer AND clause
      if (config?.rlsFilter) {
         qb = WhereBuilder.addClause(qb, config.rlsFilter);
      }

      return await this.performQuery(
         qb,
         {
            hydrator: (rows) => ({ exists: rows[0]?.count > 0 }),
         },
         { includeCounts: false, rlsFilter: config?.rlsFilter },
      );
   }
}
